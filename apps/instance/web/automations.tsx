import React, {useEffect, useState} from 'react';
import {createTranslator, formatTime, type MessageKey} from '../../../packages/i18n/index.js';
import {
  automationTriggers,
  personalOnlyTriggers,
  triggerItems,
  type AutomationAction,
  type AutomationFields,
  type AutomationListing,
  type AutomationPreview,
  type AutomationRule,
  type AutomationTrigger,
} from '../../../packages/auth/automation.js';
import {Hint, Icon, Layer, useFleetingNotice} from './navigation.js';
import {WebhookPicker, WebhooksPanel} from './webhooks.js';
import {ItemConditionEditor} from './item-condition.js';
import {WholeNumber} from './whole-number.js';
import {AutomationOutcomePicker, PunishmentPicker} from './shop.js';
import {PlanAlert} from './plans.js';
import {Skeleton} from './today-habits.js';

// Automation rules (#39, docs/AUTOMATION.md): "when this happens [N times within D days], then do that".
// A Dom writes rules about a sub they hold the points-and-punishments right over; anyone writes rules about
// themselves, which only notify. A sub sees every rule about them and what it did.
type Session = {csrfToken: string};
const triggerKeys: Record<AutomationTrigger, MessageKey> = {
  taskDone: 'automation.trigger.taskDone',
  taskLate: 'automation.trigger.taskLate',
  habitReached: 'automation.trigger.habitReached',
  habitMissed: 'automation.trigger.habitMissed',
  breach: 'automation.trigger.breach',
  ownTaskDone: 'automation.trigger.ownTaskDone',
  routineDone: 'automation.trigger.routineDone',
};
const actionKeys: Record<AutomationAction, MessageKey> = {
  pointsAdd: 'automation.action.pointsAdd',
  pointsTake: 'automation.action.pointsTake',
  punishment: 'automation.action.punishment',
  reward: 'automation.action.reward',
  webhook: 'automation.action.webhook',
  notice: 'automation.action.notice',
};
const outcomeKeys: Record<string, MessageKey> = {
  applied: 'automation.outcome.applied',
  paused: 'automation.outcome.paused',
  noRight: 'automation.outcome.noRight',
  pointsOff: 'automation.outcome.pointsOff',
  blocked: 'automation.outcome.blocked',
  dailyLimit: 'automation.outcome.dailyLimit',
  plan: 'automation.outcome.plan',
};
const errorKey = (data: Record<string, unknown>): MessageKey => {
  const key = data.messageKey;
  return key === 'workspace.capacity'
    ? 'automation.capacity'
    : key === 'workspace.paused' ||
        key === 'workspace.conflict' ||
        key === 'workspace.denied' ||
        key === 'workspace.invalid'
      ? key
      : 'automation.failed';
};
async function send(
  householdId: string,
  session: Session,
  action: string,
  body: Record<string, unknown>,
  operationId = crypto.randomUUID(),
) {
  try {
    const r = await fetch('/api/households/' + householdId + '/workspace/' + action, {
      method: 'POST',
      cache: 'no-store',
      headers: {'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken},
      body: JSON.stringify({operationId, ...body}),
    });
    return {ok: r.ok, data: (await r.json().catch(() => ({}))) as Record<string, unknown>};
  } catch {
    return {ok: false, data: {}};
  }
}

/** One line that says what a rule does, in the order people say it. */
function summary(
  rule: {fields: AutomationFields; resourceTitle: string | null; subjectName: string},
  self: boolean,
  t: ReturnType<typeof createTranslator>,
): string {
  const f = rule.fields;
  const when =
    t(triggerKeys[f.trigger]) +
    (rule.resourceTitle ? t('automation.itemSuffix', {title: rule.resourceTitle}) : '') +
    (f.threshold > 1 || f.windowDays > 1 ? t('automation.countSuffix', {count: f.threshold, days: f.windowDays}) : '');
  const then =
    f.action === 'webhook'
      ? t('automation.action.webhook')
      : f.action === 'reward'
        ? t('automation.rewardNamed', {title: f.title ?? ''})
        : f.action === 'punishment'
          ? t('automation.punishmentNamed', {title: f.title ?? ''})
          : f.action === 'notice'
            ? t(actionKeys.notice)
            : t(f.action === 'pointsAdd' ? 'automation.givePoints' : 'automation.takePoints', {count: f.points ?? 0});
  return (self ? '' : rule.subjectName + t('catalog.separator')) + t('automation.whenThen', {when, then});
}

export function AutomationsView({
  householdId,
  session,
  language,
  format,
  timeZone,
}: {
  householdId: string;
  session: Session;
  language: string;
  format: string;
  timeZone: string;
}) {
  const t = createTranslator(language),
    [archived, setArchived] = useState(false),
    [data, setData] = useState<AutomationListing>(),
    [failed, setFailed] = useState(false),
    [reload, setReload] = useState(0);
  const [editing, setEditing] = useState<AutomationRule | 'new'>(),
    [viewing, setViewing] = useState<AutomationRule>(),
    [notice, setNotice] = useState<MessageKey>();
  useFleetingNotice(notice, () => setNotice(undefined));
  useEffect(() => {
    let live = true;
    setFailed(false);
    void send(householdId, session, 'automationList', {archived}).then(r => {
      if (!live) return;
      if (r.ok) setData(r.data.automation as AutomationListing);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [householdId, archived, reload]); // eslint-disable-line react-hooks/exhaustive-deps -- householdId and session stay fixed while mounted (the workspace is keyed by them); helpers recreated each render must not retrigger the load
  if (failed) return <p role="alert">{t('automation.failed')}</p>;
  if (!data) return <Skeleton count={3} label={t('workspace.loading')} />;
  const me = data.people.find(p => p.self),
    mine = data.rules.filter(r => r.mine),
    aboutMe = data.rules.filter(r => !r.mine);
  const row = (rule: AutomationRule, open: () => void) => (
    <li key={rule.ruleId}>
      <button type="button" onClick={open}>
        <span className="grow">
          <span>
            {rule.fields.name}
            {rule.planPaused ? (
              <span className="plan-paused">{t('plan.pausedLabel')}</span>
            ) : (
              rule.state === 'paused' && <span className="plan-paused">{t('automation.paused')}</span>
            )}
          </span>
          <span className="muted">{summary(rule, rule.subjectId === me?.id, t)}</span>
          {rule.runs[0] && (
            <span className="muted">
              {t('automation.lastRun', {
                time: formatTime(new Date(rule.runs[0].at), format, timeZone),
                outcome: t(outcomeKeys[rule.runs[0].outcome] ?? 'automation.outcome.applied'),
              })}
            </span>
          )}
        </span>
        <Icon name="chevron" />
      </button>
    </li>
  );
  return (
    <section className="plain">
      <Hint label={t('hint.more')}>{t('automation.help')}</Hint>
      <WebhooksPanel householdId={householdId} csrfToken={session.csrfToken} language={language} />
      <div className="chips">
        <button type="button" aria-pressed={!archived} onClick={() => setArchived(false)}>
          {t('automation.current')}
        </button>
        <button type="button" aria-pressed={archived} onClick={() => setArchived(true)}>
          {t('automation.archived')}
        </button>
      </div>
      {!archived && (
        <div className="workspace-actions">
          <button type="button" onClick={() => setEditing('new')}>
            <Icon name="plus" />
            {t('automation.new')}
          </button>
        </div>
      )}
      {notice && <p role="status">{t(notice)}</p>}
      <h2 className="group-title">{t('automation.yours')}</h2>
      {mine.length ? (
        <ul className="menu">{mine.map(r => row(r, () => setEditing(r)))}</ul>
      ) : (
        <p className="muted">{t('automation.noneYours')}</p>
      )}
      {!archived && <p className="muted">{t('automation.limit', {limit: data.limit})}</p>}
      {!!aboutMe.length && (
        <>
          <h2 className="group-title">{t('automation.aboutYou')}</h2>
          <ul className="menu">{aboutMe.map(r => row(r, () => setViewing(r)))}</ul>
        </>
      )}
      {editing && (
        <RuleEditor
          householdId={householdId}
          session={session}
          language={language}
          format={format}
          timeZone={timeZone}
          listing={data}
          rule={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onSaved={key => {
            setEditing(undefined);
            setNotice(key);
            setReload(v => v + 1);
          }}
        />
      )}
      {viewing && (
        <Layer title={viewing.fields.name} backLabel={t('nav.back')} onClose={() => setViewing(undefined)}>
          <p>{t('automation.byDom', {name: viewing.ownerName || t('partner.unnamed')})}</p>
          <p>{summary(viewing, true, t)}</p>
          <p className="muted">{t('automation.dailyLimitShown', {count: viewing.fields.dailyLimit})}</p>
          {viewing.state === 'paused' && <p className="muted">{t('automation.paused')}</p>}
          {viewing.attachedTo && (
            <ItemConditionEditor language={language} disabled value={viewing.fields.condition} onChange={() => {}} />
          )}
          <Runs rule={viewing} language={language} format={format} timeZone={timeZone} />
        </Layer>
      )}
    </section>
  );
}

function Runs({
  rule,
  language,
  format,
  timeZone,
}: {
  rule: AutomationRule;
  language: string;
  format: string;
  timeZone: string;
}) {
  const t = createTranslator(language);
  return (
    <>
      <h3>{t('automation.history')}</h3>
      {rule.runs.length ? (
        <ul className="card-list">
          {rule.runs.map((u, i) => (
            <li key={i}>
              <span className="grow">
                {t(outcomeKeys[u.outcome] ?? 'automation.outcome.applied')}
                {u.points !== null && (
                  <span className="muted">
                    {' '}
                    {t('automation.pointsSigned', {points: (u.points > 0 ? '+' : '') + u.points})}
                  </span>
                )}
              </span>
              <span className="muted">{formatTime(new Date(u.at), format, timeZone)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{t('automation.noRuns')}</p>
      )}
    </>
  );
}

function RuleEditor({
  householdId,
  session,
  language,
  format,
  timeZone,
  listing,
  rule,
  onClose,
  onSaved,
}: {
  householdId: string;
  session: Session;
  language: string;
  format: string;
  timeZone: string;
  listing: AutomationListing;
  rule?: AutomationRule;
  onClose: () => void;
  onSaved: (notice: MessageKey) => void;
}) {
  const t = createTranslator(language),
    me = listing.people.find(p => p.self)!;
  const guided = !rule;
  const [step, setStep] = useState(0);
  const [f, setF] = useState<AutomationFields>(
    rule?.fields ?? {
      name: '',
      subjectId: (listing.people.find(p => !p.self) ?? me).id,
      trigger: 'habitMissed',
      resourceId: null,
      threshold: 1,
      windowDays: 1,
      action: 'pointsTake',
      points: 5,
      title: null,
      description: '',
      dailyLimit: 3,
    },
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<MessageKey>(),
    [preview, setPreview] = useState<AutomationPreview>(),
    [operation] = useState(() => crypto.randomUUID());
  const personal = f.subjectId === me.id,
    person = listing.people.find(p => p.id === f.subjectId) ?? me;
  const triggers = automationTriggers.filter(x => personal || !personalOnlyTriggers.includes(x));
  const actions: AutomationAction[] = (
    personal
      ? ['notice', 'webhook']
      : listing.pointsEnabled
        ? ['pointsAdd', 'pointsTake', 'reward', 'punishment', 'notice', 'webhook']
        : ['reward', 'punishment', 'notice', 'webhook']
  ) as AutomationAction[];
  const availableActions = actions.filter(
    action =>
      action !== 'webhook' ||
      !rule?.attachedTo ||
      ['taskDone', 'taskLate', 'ownTaskDone', 'habitReached', 'habitMissed'].includes(f.trigger),
  );
  const items = person.items.filter(i => triggerItems[f.trigger].includes(i.kind));
  const selectedItem = person.items.find(i => i.id === f.resourceId);
  const reviewWhen =
    t(triggerKeys[f.trigger]) +
    (selectedItem ? t('automation.itemSuffix', {title: selectedItem.title}) : '') +
    (f.threshold > 1 || f.windowDays > 1 ? t('automation.countSuffix', {count: f.threshold, days: f.windowDays}) : '');
  const reviewThen =
    f.action === 'webhook'
      ? t(actionKeys.webhook)
      : f.action === 'reward'
        ? t('automation.rewardNamed', {title: f.title ?? ''})
        : f.action === 'punishment'
          ? t('automation.punishmentNamed', {title: f.title ?? ''})
          : f.action === 'notice'
            ? t(actionKeys.notice)
            : t(f.action === 'pointsAdd' ? 'automation.givePoints' : 'automation.takePoints', {count: f.points ?? 0});
  const reviewSummary = t('automation.review.summary', {when: reviewWhen, then: reviewThen});
  // Keep the fields consistent while choosing: personal actions cannot grant outcomes; an item belongs to its trigger.
  function change(next: Partial<AutomationFields>) {
    setPreview(undefined);
    setF(old => {
      const v = {...old, ...next};
      const subject = listing.people.find(p => p.id === v.subjectId) ?? me,
        own = v.subjectId === me.id;
      if (!own && personalOnlyTriggers.includes(v.trigger)) v.trigger = 'habitMissed';
      if (own && v.action !== 'notice' && v.action !== 'webhook') v.action = 'notice';
      if (!own && !listing.pointsEnabled && (v.action === 'pointsAdd' || v.action === 'pointsTake'))
        v.action = 'punishment';
      if (
        !rule?.attachedTo &&
        v.resourceId &&
        !subject.items.some(i => i.id === v.resourceId && triggerItems[v.trigger].includes(i.kind))
      )
        v.resourceId = null;
      v.points = v.action === 'pointsAdd' || v.action === 'pointsTake' ? (v.points ?? 5) : null;
      if (v.action !== 'webhook') {
        delete v.webhookId;
        delete v.webhookReference;
      } else {
        v.webhookId ??= '';
        v.webhookReference ??= '';
        if (!['taskDone', 'taskLate', 'habitReached', 'habitMissed', 'ownTaskDone'].includes(v.trigger)) {
          v.trigger = own ? 'ownTaskDone' : 'taskDone';
          v.resourceId = null;
        }
      }
      if (v.action !== 'reward') delete v.catalogSelection;
      if (v.action === 'punishment' || v.action === 'reward') {
        v.title = v.title ?? '';
      } else {
        v.title = null;
        if (v.action !== 'webhook') v.description = '';
      }
      return v;
    });
  }
  const ready =
    !!f.name.trim() &&
    (!['punishment', 'reward'].includes(f.action) || !!f.title?.trim()) &&
    (f.action !== 'reward' || !!f.catalogSelection) &&
    (f.action !== 'webhook' || !!f.webhookId);
  const canContinue = step === 0 ? !!f.name.trim() : ready;
  const clean = (): AutomationFields => ({
    ...f,
    name: f.name.trim(),
    title: f.title === null ? null : f.title.trim(),
    description: f.description.trim(),
  });
  async function save() {
    if (busy || !ready) return;
    setBusy(true);
    setError(undefined);
    const r = await send(
      householdId,
      session,
      'automationSave',
      {ruleId: rule?.ruleId ?? null, version: rule?.version ?? null, fields: clean()},
      operation,
    );
    setBusy(false);
    if (r.ok) onSaved('automation.saved');
    else setError(errorKey(r.data));
  }
  async function dryRun() {
    if (busy || !ready) return;
    setBusy(true);
    setError(undefined);
    const r = await send(householdId, session, 'automationPreview', {fields: clean()});
    setBusy(false);
    if (r.ok) setPreview(r.data.preview as AutomationPreview);
    else setError(errorKey(r.data));
  }
  async function state(next: 'active' | 'paused' | 'archived') {
    if (!rule || busy) return;
    setBusy(true);
    setError(undefined);
    const r = await send(householdId, session, 'automationState', {
      ruleId: rule.ruleId,
      version: rule.version,
      state: next,
    });
    setBusy(false);
    if (r.ok)
      onSaved(
        next === 'archived'
          ? 'automation.archivedNotice'
          : next === 'paused'
            ? 'automation.pausedNotice'
            : 'automation.resumedNotice',
      );
    else setError(errorKey(r.data));
  }
  const archived = rule?.state === 'archived';
  return (
    <Layer title={t(rule ? 'automation.edit' : 'automation.new')} backLabel={t('nav.back')} onClose={onClose}>
      <form
        className="quick-form"
        onSubmit={e => {
          e.preventDefault();
          if (guided && step < 2) {
            if (canContinue) setStep(step + 1);
            return;
          }
          void save();
        }}
      >
        <fieldset className="bare" disabled={busy || archived}>
          {guided && (
            <>
              <p className="muted">{t('automation.stepProgress', {current: step + 1, total: 3})}</p>
              <h2>
                {t(
                  step === 0
                    ? 'automation.step.whenTitle'
                    : step === 1
                      ? 'automation.step.thenTitle'
                      : 'automation.step.reviewTitle',
                )}
              </h2>
            </>
          )}
          {rule?.attachedTo && <p className="muted">{t('automation.attachHelp')}</p>}
          {(rule || step === 0) && (
            <>
              <label>
                {t(guided ? 'automation.nameQuestion' : 'automation.name')}
                <input required maxLength={80} value={f.name} onChange={e => change({name: e.target.value})} />
              </label>
              <fieldset className="bare" disabled={!!rule?.attachedTo}>
                <label>
                  {t(guided ? 'automation.aboutQuestion' : 'automation.about')}
                  <select value={f.subjectId} onChange={e => change({subjectId: e.target.value})}>
                    {listing.people.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.self ? t('automation.aboutMe') : p.name || t('partner.unnamed')}
                      </option>
                    ))}
                  </select>
                </label>
                {personal && <p className="muted">{t('automation.personalHint')}</p>}
                <label>
                  {t(guided ? 'automation.whenQuestion' : 'automation.when')}
                  <select value={f.trigger} onChange={e => change({trigger: e.target.value as AutomationTrigger})}>
                    {triggers.map(x => (
                      <option key={x} value={x}>
                        {t(triggerKeys[x])}
                      </option>
                    ))}
                  </select>
                </label>
                {triggerItems[f.trigger].length > 0 && (
                  <label>
                    {t(guided ? 'automation.whichQuestion' : 'automation.which')}
                    <select value={f.resourceId ?? ''} onChange={e => change({resourceId: e.target.value || null})}>
                      <option value="">{t('automation.anyItem')}</option>
                      {items.map(i => (
                        <option key={i.id} value={i.id}>
                          {i.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <details>
                  <summary>{t('automation.moreOptions')}</summary>
                  <p className="muted">{t('automation.frequencyHelp')}</p>
                  <div className="row">
                    <label>
                      {t('automation.times')}
                      <WholeNumber value={f.threshold} min={1} max={50} onChange={n => change({threshold: n})} />
                    </label>
                    <label>
                      {t('automation.withinDays')}
                      <WholeNumber value={f.windowDays} min={1} max={30} onChange={n => change({windowDays: n})} />
                    </label>
                  </div>
                </details>
              </fieldset>
            </>
          )}
          {rule?.attachedTo && (
            <ItemConditionEditor
              language={language}
              disabled={busy || !!archived}
              value={f.condition}
              onChange={condition => change({condition})}
            />
          )}
          {(rule || step === 1) && (
            <>
              <label>
                {t(guided ? 'automation.thenQuestion' : 'automation.then')}
                <select value={f.action} onChange={e => change({action: e.target.value as AutomationAction})}>
                  {availableActions.map(x => (
                    <option key={x} value={x}>
                      {t(actionKeys[x])}
                    </option>
                  ))}
                </select>
              </label>
              {f.action === 'webhook' && (
                <>
                  <WebhookPicker
                    householdId={householdId}
                    csrfToken={session.csrfToken}
                    language={language}
                    disabled={busy || !!archived}
                    value={f.webhookId}
                    onChange={webhookId => change({webhookId})}
                  />
                  <label>
                    {t('webhook.reference')}
                    <input
                      maxLength={120}
                      value={f.webhookReference ?? ''}
                      onChange={e => change({webhookReference: e.target.value})}
                    />
                  </label>
                  <label>
                    {t('webhook.message')}
                    <textarea
                      maxLength={500}
                      value={f.description}
                      onChange={e => change({description: e.target.value})}
                    />
                  </label>
                </>
              )}
              {f.points !== null && (
                <label>
                  {t('authority.amount')}
                  <WholeNumber value={f.points} min={1} max={10000} onChange={n => change({points: n})} />
                </label>
              )}
              {f.action === 'reward' && (
                <>
                  <AutomationOutcomePicker
                    householdId={householdId}
                    language={language}
                    kind="reward"
                    selection={f.catalogSelection}
                    disabled={busy || !!archived}
                    onPick={item =>
                      change({
                        title: item.title,
                        description: item.description,
                        catalogSelection: {itemId: item.itemId, version: item.version},
                      })
                    }
                  />
                  <p>{f.title || t('automation.rewardChoose')}</p>
                  <p className="muted">{t('automation.rewardHelp')}</p>
                </>
              )}
              {f.action === 'punishment' && (
                <>
                  <PunishmentPicker
                    householdId={householdId}
                    language={language}
                    onPick={item =>
                      change({title: item.title.slice(0, 120), description: item.description.slice(0, 500)})
                    }
                  />
                  <label>
                    {t('library.title')}
                    <input
                      required
                      maxLength={120}
                      value={f.title ?? ''}
                      onChange={e => change({title: e.target.value})}
                    />
                  </label>
                  <label>
                    {t('library.body')}
                    <textarea
                      maxLength={500}
                      value={f.description}
                      onChange={e => change({description: e.target.value})}
                    />
                  </label>
                </>
              )}
            </>
          )}
          {rule && (
            <>
              <label>
                {t('automation.dailyLimit')}
                <WholeNumber value={f.dailyLimit} min={1} max={20} onChange={n => change({dailyLimit: n})} />
              </label>
              <p className="muted">{t('automation.safetyHint')}</p>
            </>
          )}
          {guided && step === 2 && (
            <>
              <section className="card-list automation-review">
                <h3>{t('automation.review.title')}</h3>
                <p>
                  {personal ? '' : (person.name || t('partner.unnamed')) + t('catalog.separator')}
                  {reviewSummary}
                </p>
                <p className="muted">{t('automation.dailyLimitShown', {count: f.dailyLimit})}</p>
                {f.action === 'webhook' && (
                  <>
                    <WebhookPicker
                      householdId={householdId}
                      csrfToken={session.csrfToken}
                      language={language}
                      disabled
                      value={f.webhookId}
                      onChange={() => {}}
                    />
                    {!!f.webhookReference && <p>{t('automation.review.reference', {reference: f.webhookReference})}</p>}
                    {!!f.description && <p>{t('automation.review.message', {message: f.description})}</p>}
                  </>
                )}
                <p className="muted">{t('automation.review.help')}</p>
                <p className="muted">{t('automation.review.enabled')}</p>
                <details>
                  <summary>{t('automation.moreOptions')}</summary>
                  <label>
                    {t('automation.dailyLimit')}
                    <WholeNumber value={f.dailyLimit} min={1} max={20} onChange={n => change({dailyLimit: n})} />
                  </label>
                </details>
              </section>
              <p className="muted">{t('automation.safetyHint')}</p>
            </>
          )}
          {preview && (
            <p role="status">
              {t('automation.previewResult', {fired: preview.fired, events: preview.events, days: preview.days})}
            </p>
          )}
          {error && <PlanAlert error={error} householdId={householdId} language={language} />}
          <div className="workspace-actions">
            {guided && step > 0 && (
              <button type="button" className="secondary" onClick={() => setStep(step - 1)}>
                {t('automation.step.back')}
              </button>
            )}
            {guided && step < 2 && (
              <button type="button" disabled={!canContinue} onClick={() => setStep(step + 1)}>
                {t('automation.step.continue')}
              </button>
            )}
            {(rule || step === 2) && (
              <>
                {!rule && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={!ready}
                    onClick={() => {
                      void dryRun();
                    }}
                  >
                    {t('automation.preview')}
                  </button>
                )}
                <button type="submit" disabled={!ready}>
                  {t(rule ? 'automation.saveChanges' : 'automation.createEnabled')}
                </button>
              </>
            )}
          </div>
        </fieldset>
      </form>
      {rule && (
        <div className="workspace-actions">
          {rule.state === 'active' && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                void state('paused');
              }}
            >
              {t('automation.pause')}
            </button>
          )}
          {rule.state === 'paused' && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                void state('active');
              }}
            >
              {t('automation.resume')}
            </button>
          )}
          {rule.state !== 'archived' ? (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                void state('archived');
              }}
            >
              {t('automation.archive')}
            </button>
          ) : (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                void state('active');
              }}
            >
              {t('automation.restore')}
            </button>
          )}
        </div>
      )}
      {rule && <Runs rule={rule} language={language} format={format} timeZone={timeZone} />}
    </Layer>
  );
}
