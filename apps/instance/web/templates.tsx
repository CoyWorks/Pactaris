import React, {useRef, useState} from 'react';
import {createTranslator, type MessageKey} from '../../../packages/i18n/index.js';
import {
  itemRequest,
  templates,
  type HabitTarget,
  type Template,
  type TemplateKind,
} from '../../../packages/templates/index.js';
import type {RoutineDetail} from '../../../packages/auth/routines.js';
import {Hint, Icon, Layer} from './navigation.js';
import {authoritySend} from './authority.js';
import {post} from './quick-add.js';
type Session = {csrfToken: string};
type Sent = {ok: true; data: Record<string, unknown>} | {ok: false; key: MessageKey; unknown: boolean};
/** One item the template created, with what is needed to archive it again. */
type Created = {
  index: number;
  module: 'library' | 'routines' | 'authority';
  action: string;
  id: string;
  version: string;
  started?: boolean;
};
const kinds: {kind: TemplateKind; title: MessageKey; help: MessageKey}[] = [
  {kind: 'rules', title: 'templates.kind.rules', help: 'templates.note.rules'},
  {kind: 'habits', title: 'templates.kind.habits', help: 'templates.note.habits'},
  {kind: 'catalog', title: 'templates.kind.catalog', help: 'templates.note.catalog'},
];

async function send(householdId: string, session: Session, module: Created['module'], action: string, body: object) {
  const payload = body as Record<string, unknown>;
  if (module !== 'authority') return (await post(householdId, session.csrfToken, module, action, payload)) as Sent;
  const r = await authoritySend(householdId, session, action, payload);
  return (r.ok ? {ok: true, data: r.data as unknown as Record<string, unknown>} : r) as Sent;
}

/** Curated templates (#37): pick one, choose its items and add them as private drafts. */
export function TemplatesView({
  householdId,
  session,
  language,
  timeZone,
  subjects,
}: {
  householdId: string;
  session: Session;
  language: string;
  timeZone: string;
  /** People this member may set habits for. */
  subjects: {membershipId: string; name: string}[];
}) {
  const t = createTranslator(language),
    [open, setOpen] = useState<Template>();
  const all = templates(language);
  return (
    <section className="plain">
      <Hint label={t('hint.more')}>{t('templates.help')}</Hint>
      {kinds.map(group => (
        <React.Fragment key={group.kind}>
          <h2 className="group-title">{t(group.title)}</h2>
          <ul className="menu">
            {all
              .filter(template => template.kind === group.kind)
              .map(template => (
                <li key={template.id}>
                  <button type="button" onClick={() => setOpen(template)}>
                    <span className="grow">
                      <span>{template.name}</span>
                      <span className="muted">{template.summary}</span>
                    </span>
                    <Icon name="chevron" />
                  </button>
                </li>
              ))}
          </ul>
        </React.Fragment>
      ))}
      {open && (
        <TemplateApply
          key={open.id}
          template={open}
          householdId={householdId}
          session={session}
          language={language}
          timeZone={timeZone}
          subjects={subjects}
          onClose={() => setOpen(undefined)}
        />
      )}
    </section>
  );
}

function TemplateApply({
  template,
  householdId,
  session,
  language,
  timeZone,
  subjects,
  onClose,
}: {
  template: Template;
  householdId: string;
  session: Session;
  language: string;
  timeZone: string;
  subjects: {membershipId: string; name: string}[];
  onClose: () => void;
}) {
  const t = createTranslator(language);
  const [selected, setSelected] = useState(() => template.items.map(() => true)),
    [target, setTarget] = useState<string>('self'),
    [start, setStart] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<MessageKey>(),
    [created, setCreated] = useState<Created[]>([]),
    [done, setDone] = useState<'added' | 'undone' | 'undoPartial'>();
  // Operation IDs survive a failed attempt, so retrying an uncertain request never creates a second copy.
  const operations = useRef(new Map<string, string>());
  const operation = (key: string) => {
    if (!operations.current.has(key)) operations.current.set(key, crypto.randomUUID());
    return operations.current.get(key)!;
  };
  const habitTarget: HabitTarget = target === 'self' ? {self: true} : {self: false, subjectId: target};
  const chosen = template.items.map((_, i) => i).filter(i => selected[i]);
  const locked = busy || created.length > 0;

  /** Creates one item, then pauses a sub's habit or starts it only when asked. Returns false to stop. */
  async function createOne(index: number, made: Created[]): Promise<boolean> {
    let record = made.find(c => c.index === index);
    if (!record) {
      const request = itemRequest(template, index, operation('create:' + index), {timeZone, target: habitTarget}),
        result = await send(householdId, session, request.module, request.action, request.body);
      if (!result.ok) return fail(result, 'create:' + index);
      const id = String(result.data.documentId ?? result.data.routineId ?? result.data.resourceId);
      record = {index, module: request.module, action: request.action, id, version: '1'};
      made.push(record);
      setCreated([...made]);
    }
    if (record.action === 'habitSave' && record.version === '1' && !start) {
      const paused = await send(householdId, session, 'authority', 'habitState', {
        operationId: operation('pause:' + index),
        habitId: record.id,
        version: '1',
        state: 'paused',
      });
      if (!paused.ok) return fail(paused, 'pause:' + index);
      record.version = '2';
    }
    if (record.action === 'routineCreate' && start && !record.started) {
      // Starting is the same explicit second command as in the routine form; a failure leaves a draft.
      const read = await send(householdId, session, 'routines', 'routineRead', {
        operationId: crypto.randomUUID(),
        routineId: record.id,
        day: null,
      });
      const routine = read.ok ? (read.data.routine as RoutineDetail) : undefined;
      if (routine) {
        const started = await send(householdId, session, 'routines', 'routineActivate', {
          operationId: operation('start:' + index),
          routineId: record.id,
          version: routine.version,
          epoch: routine.epoch,
          memberEpoch: routine.memberEpoch,
        });
        if (started.ok) record.started = true;
      }
    }
    return true;
  }
  function fail(result: Extract<Sent, {ok: false}>, key: string) {
    setError(result.key);
    if (!result.unknown) operations.current.delete(key);
    return false;
  }
  async function apply() {
    if (busy || !chosen.length) return;
    setBusy(true);
    setError(undefined);
    const made = [...created];
    try {
      for (const index of chosen) if (!(await createOne(index, made))) return;
      setDone('added');
    } finally {
      setBusy(false);
    }
  }
  /** Archives everything this template just added. Archived items can be restored from their own section. */
  async function undo() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    let failed = false;
    try {
      for (const item of created) {
        const operationId = crypto.randomUUID();
        let result: Sent;
        if (item.module === 'library')
          result = await send(householdId, session, 'library', 'documentArchive', {
            operationId,
            documentId: item.id,
            version: '1',
          });
        else if (item.module === 'routines') {
          const read = await send(householdId, session, 'routines', 'routineRead', {
            operationId: crypto.randomUUID(),
            routineId: item.id,
            day: null,
          });
          result = read.ok
            ? await send(householdId, session, 'routines', 'routineArchive', {
                operationId,
                routineId: item.id,
                version: (read.data.routine as RoutineDetail).version,
              })
            : read;
        } else if (item.action === 'habitSave')
          result = await send(householdId, session, 'authority', 'habitState', {
            operationId,
            habitId: item.id,
            version: item.version,
            state: 'archived',
          });
        else
          result = await send(householdId, session, 'authority', 'shopArchive', {
            operationId,
            itemId: item.id,
            version: '1',
          });
        if (!result.ok) failed = true;
      }
      setCreated([]);
      setDone(failed ? 'undoPartial' : 'undone');
    } finally {
      setBusy(false);
    }
  }

  const detail = (index: number) => {
    if (template.kind === 'rules') {
      const item = template.items[index]!;
      return {
        title: item.title,
        text: item.body,
        tag: t(item.kind === 'rule' ? 'templates.rule' : 'templates.protocol'),
      };
    }
    if (template.kind === 'habits') {
      const item = template.items[index]!;
      return {
        title: item.title,
        text: item.description,
        tag: t('templates.goal', {mode: item.mode, target: item.target, period: item.period}),
      };
    }
    const item = template.items[index]!;
    return {
      title: item.title,
      text: item.description,
      tag: item.kind === 'reward' ? t('templates.points', {points: item.points}) : t('templates.punishment'),
    };
  };
  const status = error ? (
    <p role="alert">{t(error)}</p>
  ) : done ? (
    <p role="status">
      {done === 'added'
        ? t('templates.added', {count: created.length})
        : t(done === 'undone' ? 'templates.undone' : 'templates.undoPartial')}
    </p>
  ) : undefined;
  return (
    <Layer title={template.name} backLabel={t('nav.back')} onClose={onClose} status={status}>
      <p>{template.summary}</p>
      <p className="muted">{template.guidance}</p>
      <p className="muted">{t(kinds.find(k => k.kind === template.kind)!.help)}</p>
      <form
        className="quick-form"
        onSubmit={e => {
          e.preventDefault();
          void apply();
        }}
      >
        {template.kind === 'habits' && (
          <>
            <label>
              {t('templates.for')}
              <select value={target} disabled={locked} onChange={e => setTarget(e.target.value)}>
                <option value="self">{t('templates.forMe')}</option>
                {subjects.map(s => (
                  <option key={s.membershipId} value={s.membershipId}>
                    {s.name || t('partner.unnamed')}
                  </option>
                ))}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" disabled={locked} checked={start} onChange={e => setStart(e.target.checked)} />
              {t('templates.startNow')}
            </label>
          </>
        )}
        <fieldset>
          <legend>{t('templates.items')}</legend>
          {template.items.map((_, index) => {
            const item = detail(index);
            return (
              <label className="check" key={index}>
                <input
                  type="checkbox"
                  disabled={locked}
                  checked={selected[index]}
                  onChange={e => setSelected(s => s.map((v, i) => (i === index ? e.target.checked : v)))}
                />
                <span className="grow">
                  <span>{item.title}</span>
                  <span className="muted">{item.tag}</span>
                  {item.text && <span className="muted">{item.text}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
        <p className="muted">{t('templates.version', {version: template.version})}</p>
        {done !== 'added' && done !== 'undone' && (
          <button type="submit" disabled={busy || !chosen.length}>
            {created.length ? t('templates.retry') : t('templates.add', {count: chosen.length})}
          </button>
        )}
      </form>
      {created.length > 0 && (
        <div className="workspace-actions">
          <button type="button" className="secondary" disabled={busy} onClick={() => void undo()}>
            {t('templates.undo', {count: created.length})}
          </button>
        </div>
      )}
    </Layer>
  );
}
