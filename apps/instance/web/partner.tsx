import {TimeZoneField} from './time-zone-field.js';
import {useHorizonDate, useHorizonDateTime} from './plan-horizon.js';
import {CalendarPrivacyField, markCalendar} from './planner.js';
import type {PointsSettings} from '../../../packages/auth/workspace.js';
import {Hint, Layer, navigate, useLocation, useFleetingNotice} from './navigation.js';
import {TaskRewardPicker} from './task-reward-picker.js';
import {ApprovalQueue, ApprovalRound, ProofAttach, ProofViewer} from './task-proof.js';
import React, {useEffect, useRef, useState} from 'react';
import {createTranslator, formatTime, type MessageKey} from '../../../packages/i18n/index.js';
import type {
  PartnerAction,
  PartnerFields,
  PartnerResult,
  PartnerDetail,
  PartnerChoice,
  PartnerState,
  AssignmentPolicy,
  TaskSchedule,
  TaskSeries,
} from '../../../packages/auth/partner.js';
import {PlanAlert, PlanPaused, usePlanFrozen} from './plans.js';
import {AttachedAutomationEditor} from './attached-automation.js';
import type {AttachedAutomationConfig} from '../../../packages/auth/automation.js';
const states: Record<PartnerState, MessageKey> = {
  assigned: 'partner.assigned',
  offered: 'partner.offered',
  accepted: 'partner.accepted',
  in_progress: 'partner.inProgress',
  submitted: 'partner.submitted',
  changes_requested: 'partner.changes',
  done: 'partner.done',
  declined: 'partner.declined',
  cancelled: 'partner.cancelled',
};
const actions: Partial<Record<PartnerAction | 'membershipEnded' | 'partnerApproval' | 'partnerMove', MessageKey>> = {
  partnerApproval: 'partner.approvalGiven',
  partnerMove: 'partner.moved',
  partnerSeriesCancel: 'partner.seriesCancel',
  partnerAssign: 'partner.assign',
  partnerOffer: 'partner.offered',
  partnerAccept: 'partner.accept',
  partnerDecline: 'partner.decline',
  partnerStart: 'partner.start',
  partnerSubmit: 'partner.submit',
  partnerApprove: 'partner.approve',
  partnerChanges: 'partner.requestChanges',
  partnerCancel: 'partner.cancel',
  partnerReopen: 'partner.reopen',
  membershipEnded: 'partner.departure',
};
const failure = (e: unknown): MessageKey =>
  [
    'partner.invalid',
    'partner.denied',
    'partner.conflict',
    'partner.paused',
    'partner.capacity',
    'partner.horizon',
    'partner.proofRequired',
    'partner.unavailable',
    'errors.request',
    'errors.rateLimited',
  ].includes((e as {messageKey: string})?.messageKey)
    ? (e as {messageKey: MessageKey}).messageKey
    : 'partner.unavailable';
const blank = (): PartnerFields => ({title: '', description: '', priority: 'normal', dueAt: null});
export function missingRequiredProof(task: Pick<PartnerDetail, 'proofRequired' | 'proof'>, now = Date.now()): boolean {
  return (
    !!task.proofRequired &&
    !(
      task.proof?.state === 'stored' &&
      !task.proof.bound &&
      task.proof.available &&
      Date.parse(task.proof.expiresAt) > now
    )
  );
}
type Pending = {action: PartnerAction; body: Record<string, unknown>};
export function PartnerPanel({
  householdId,
  session,
  language,
  format,
  timeZone,
  pointsSettings,
  outcomeSubjects = [],
}: {
  householdId: string;
  session: {csrfToken: string};
  language: string;
  format: string;
  timeZone: string;
  pointsSettings?: PointsSettings;
  outcomeSubjects?: string[];
}) {
  const t = createTranslator(language),
    base = '/api/households/' + householdId + '/participant-tasks/',
    [listing, setListing] = useState<PartnerResult>(),
    [filter, setFilter] = useState('active'),
    [cursor, setCursor] = useState<string>(),
    [refresh, setRefresh] = useState(0),
    [detail, setDetail] = useState<PartnerDetail>(),
    [choices, setChoices] = useState<PartnerChoice[]>([]),
    [choiceCursor, setChoiceCursor] = useState<string | null>(),
    [choice, setChoice] = useState(''),
    [assignee, setAssignee] = useState(''),
    [fields, setFields] = useState<PartnerFields>(),
    [due, setDue] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [note, setNote] = useState(''),
    [error, setError] = useState<MessageKey>(),
    [notice, setNotice] = useState<MessageKey>(),
    [busy, setBusy] = useState(false),
    [draft, setDraft] = useState<Pending>(),
    [confirmAction, setConfirmAction] = useState<PartnerAction>(),
    [policyMode, setPolicyMode] = useState<'direct' | 'explicit'>('direct'),
    [policyId, setPolicyId] = useState(''),
    [automation, setAutomation] = useState<AttachedAutomationConfig | null>(null);
  const [giveStep, setGiveStep] = useState(0);
  const maxDue = useHorizonDateTime();
  useFleetingNotice(notice, () => setNotice(undefined));
  const [schedule, setSchedule] = useState<TaskSchedule>(),
    [editingSeries, setEditingSeries] = useState<TaskSeries>(),
    [mode, setMode] = useState<'give' | 'offer'>('give'),
    [hideTitle, setHideTitle] = useState(false),
    {search} = useLocation();
  const writing = useRef(false),
    blocked = busy || !!draft;
  async function request(action: PartnerAction, input: Record<string, unknown>, signal: AbortSignal) {
    const r = await fetch(base + action, {
        method: 'POST',
        signal,
        cache: 'no-store',
        headers: {'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken},
        body: JSON.stringify(input),
      }),
      data = await r.json();
    if (!r.ok) throw {...data, status: r.status};
    return data as PartnerResult;
  }
  useEffect(() => {
    let gone = false,
      active: AbortController | undefined,
      timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      if (gone || active || document.hidden || !navigator.onLine) return;
      active = new AbortController();
      const deadline = setTimeout(() => active?.abort(), 12000);
      try {
        const [data, policies] = await Promise.all([
          request(
            'partnerList',
            {operationId: crypto.randomUUID(), filter, ...(cursor ? {after: cursor} : {})},
            active.signal,
          ),
          request('partnerPolicyList', {operationId: crypto.randomUUID()}, active.signal),
        ]);
        if (!gone) {
          setListing({...data, policies: policies.policies});
          setError(undefined);
        }
      } catch (e) {
        if (!gone) {
          setListing(undefined);
          setError(failure(e));
        }
      } finally {
        clearTimeout(deadline);
        active = undefined;
        if (!gone)
          timer = setTimeout(() => {
            void load();
          }, 300000);
      }
    }
    const resume = () => {
      if (timer) clearTimeout(timer);
      if (document.hidden) active?.abort();
      else void load();
    };
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === householdId) resume();
    };
    void load();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('pactaris:taskChanges', changed);
    return () => {
      gone = true;
      active?.abort();
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('pactaris:taskChanges', changed);
    };
  }, [base, filter, cursor, refresh]); // eslint-disable-line react-hooks/exhaustive-deps -- householdId and session stay fixed while mounted (the workspace is keyed by them); helpers recreated each render must not retrigger the load
  async function inspect(taskId: string, afterVersion?: string) {
    setBusy(true);
    setError(undefined);
    const c = new AbortController(),
      deadline = setTimeout(() => c.abort(), 12000);
    try {
      const r = await request(
        'partnerRead',
        {operationId: crypto.randomUUID(), taskId, ...(afterVersion ? {afterVersion} : {})},
        c.signal,
      );
      setDetail(r.task);
      setFields(undefined);
      setNote('');
      setConfirmAction(undefined);
    } catch (e) {
      setDetail(undefined);
      setError(failure(e));
    } finally {
      clearTimeout(deadline);
      setBusy(false);
    }
  }
  async function prepare(after?: string, series?: TaskSeries) {
    setMode('offer');
    setBusy(true);
    setError(undefined);
    const c = new AbortController(),
      deadline = setTimeout(() => c.abort(), 12000);
    try {
      const r = await request(
        'partnerOptions',
        {operationId: crypto.randomUUID(), ...(after ? {after} : {})},
        c.signal,
      );
      setChoices(r.choices ?? []);
      setChoiceCursor(r.nextCursor);
      setChoice('');
      setAssignee('');
      setPolicyId('');
      setConfirmed(false);
      setFields(blank());
      setDue('');
      setSchedule(undefined);
      setAutomation(null);
      setEditingSeries(series);
      setDetail(undefined);
      if (series) {
        setFields(series.fields);
        setSchedule(series.schedule);
        const policy = listing?.policies?.find(p => p.policyId === series.policyId);
        if (policy) {
          setChoice(policy.agreementId);
          setAssignee(policy.assigneeId);
          setPolicyId(policy.policyId);
        }
      }
    } catch (e) {
      setChoices([]);
      setFields(undefined);
      setError(failure(e));
    } finally {
      clearTimeout(deadline);
      setBusy(false);
    }
  }
  // People you can give tasks to directly: Dom links and delegations keep an active direct assignment for each.
  const givers = (listing?.policies ?? [])
    .filter(p => p.state === 'active' && p.mode === 'direct' && p.creatorId === listing?.actorMembershipId)
    .filter((p, i, all) => all.findIndex(q => q.assigneeId === p.assigneeId) === i);
  const chosen = listing?.policies?.find(p => p.policyId === policyId);
  function give(person?: string, series?: TaskSeries) {
    setMode('give');
    setGiveStep(0);
    setHideTitle(false);
    setDetail(undefined);
    setConfirmed(true);
    setDue('');
    setAutomation(null);
    setEditingSeries(series);
    setSchedule(series?.schedule);
    setFields(series ? series.fields : blank());
    const policy = series
      ? listing?.policies?.find(p => p.policyId === series.policyId)
      : (givers.find(p => p.assigneeId === person) ?? (givers.length === 1 ? givers[0] : undefined));
    setAssignee(policy?.assigneeId ?? '');
    setPolicyId(policy?.policyId ?? '');
  }
  // Links from People and the add menu: ?give=<membership or any> opens the form, ?task=<id> opens a task.
  useEffect(() => {
    if (!listing) return;
    const params = new URLSearchParams(search),
      person = params.get('give'),
      task = params.get('task');
    if (!person && !task) return;
    params.delete('give');
    params.delete('task');
    navigate(window.location.pathname + '?' + params.toString(), true);
    if (task) void inspect(task);
    else give(person === 'any' ? undefined : person!);
  }, [listing, search]); // eslint-disable-line react-hooks/exhaustive-deps -- opens a deep link once per listing and URL; give and inspect are recreated each render
  async function change(
    action: PartnerAction,
    input: Record<string, unknown>,
    retry?: Pending,
    after?: (result: Record<string, unknown>) => Promise<boolean>,
  ) {
    if (writing.current || (!retry && draft)) return;
    writing.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    const pending = retry ?? {action, body: {operationId: crypto.randomUUID(), ...input}},
      c = new AbortController(),
      deadline = setTimeout(() => c.abort(), 15000);
    setDraft(pending);
    try {
      const result = (await request(pending.action, pending.body, c.signal)) as Record<string, unknown>;
      const followed = !after || (await after(result));
      setDraft(undefined);
      setFields(undefined);
      if (action === 'partnerStart' && detail) {
        try {
          const updated = await request(
            'partnerRead',
            {operationId: crypto.randomUUID(), taskId: detail.taskId},
            c.signal,
          );
          setDetail(updated.task);
        } catch {
          setDetail(undefined);
        }
      } else setDetail(undefined);
      setConfirmAction(undefined);
      setRefresh(v => v + 1);
      setNotice(followed ? 'partner.saved' : 'calendar.markFailed');
    } catch (e) {
      setError(failure(e));
      const status = (e as {status?: number})?.status;
      if (status && status < 500) setDraft(undefined);
      else setNotice('partner.unknown');
    } finally {
      clearTimeout(deadline);
      writing.current = false;
      setBusy(false);
    }
  }
  const selected = choices.find(c => c.agreementId === choice);
  const availablePolicies =
    listing?.policies?.filter(
      p =>
        p.state === 'active' &&
        p.creatorId === listing.actorMembershipId &&
        p.assigneeId === assignee &&
        p.agreementId === choice &&
        p.agreementVersion === selected?.agreementVersion,
    ) ?? [];
  const preferredPolicy = availablePolicies.find(p => p.mode === 'direct') ?? availablePolicies[0];
  useEffect(() => {
    if (mode === 'offer') {
      setPolicyId(preferredPolicy?.policyId ?? '');
      setConfirmed(false);
    }
  }, [choice, assignee, preferredPolicy?.policyId, mode]);
  const offeredActions: PartnerAction[] = detail
    ? detail.role === 'assignee'
      ? detail.state === 'offered'
        ? ['partnerAccept', 'partnerDecline']
        : detail.state === 'assigned' || detail.state === 'accepted' || detail.state === 'changes_requested'
          ? ['partnerStart']
          : detail.state === 'in_progress'
            ? ['partnerSubmit']
            : []
      : detail.state === 'submitted' &&
          !detail.approvals?.some(a => a.membershipId === listing?.actorMembershipId && a.decision !== null)
        ? ['partnerApprove', 'partnerChanges']
        : detail.state === 'done'
          ? ['partnerReopen']
          : []
    : [];
  if (detail && !['done', 'declined', 'cancelled'].includes(detail.state)) offeredActions.push('partnerCancel');
  const layerOpen = !!(fields || detail),
    status = (
      <>
        {error && <PlanAlert error={error} householdId={householdId} language={language} />}
        {notice && <p role="status">{t(notice)}</p>}
        {draft && (
          <div className="notice">
            <p>{t('workspace.retryNotice')}</p>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void change(draft.action, draft.body, draft);
              }}
            >
              {t('onboarding.retry')}
            </button>
            <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>
              {t('consent.discardRetry')}
            </button>
          </div>
        )}
      </>
    );
  return (
    <section>
      <h2>{t('partner.title')}</h2>
      <Hint label={t('hint.more')}>{t('partner.description')}</Hint>
      {!layerOpen && (
        <>
          {error && <PlanAlert error={error} householdId={householdId} language={language} />}
          {notice && <p role="status">{t(notice)}</p>}
        </>
      )}
      {!layerOpen && (
        <>
          {draft && (
            <div className="notice">
              <p>{t('workspace.retryNotice')}</p>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void change(draft.action, draft.body, draft);
                }}
              >
                {t('onboarding.retry')}
              </button>
              <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>
                {t('consent.discardRetry')}
              </button>
            </div>
          )}
        </>
      )}
      <div className="workspace-actions">
        <button type="button" disabled={blocked} onClick={() => give()}>
          {t('partner.give')}
        </button>
        <button
          type="button"
          disabled={blocked}
          onClick={() => {
            setFilter(filter === 'closed' ? 'active' : 'closed');
            setCursor(undefined);
            setListing(undefined);
            setDetail(undefined);
          }}
        >
          {t(filter === 'closed' ? 'partner.active' : 'partner.closed')}
        </button>
        <button
          type="button"
          disabled={blocked}
          onClick={() => {
            setFilter('todo');
            setCursor(undefined);
            setListing(undefined);
            setDetail(undefined);
          }}
        >
          {t('partner.myTodo')}
        </button>
      </div>
      {fields && mode === 'give' && !givers.length && !editingSeries && (
        <Layer title={t('partner.give')} backLabel={t('nav.back')} onClose={() => setFields(undefined)} status={status}>
          <div className="document-editor">
            <p>{t('partner.giveNone')}</p>
            <button
              type="button"
              onClick={() => {
                setFields(undefined);
                navigate(window.location.pathname + '?view=authority');
              }}
            >
              {t('partner.giveSetUp')}
            </button>
            <button type="button" className="secondary" onClick={() => setFields(undefined)}>
              {t('onboarding.cancel')}
            </button>
          </div>
        </Layer>
      )}
      {fields && mode === 'give' && (!!givers.length || !!editingSeries) && (
        <Layer title={t('partner.give')} backLabel={t('nav.back')} onClose={() => setFields(undefined)} status={status}>
          <form
            className="document-editor"
            onSubmit={e => {
              e.preventDefault();
              if (!editingSeries && giveStep < 2) {
                setGiveStep(giveStep + 1);
                return;
              }
              const policy = chosen;
              if (!policy) return;
              void change(
                schedule ? (editingSeries ? 'partnerSeriesUpdate' : 'partnerSeriesCreate') : 'partnerAssign',
                {
                  ...(schedule
                    ? {
                        schedule,
                        ...(editingSeries ? {seriesId: editingSeries.seriesId, version: editingSeries.version} : {}),
                      }
                    : {
                        agreementId: policy.agreementId,
                        agreementVersion: policy.agreementVersion,
                        assigneeId: policy.assigneeId,
                      }),
                  policyId: policy.policyId,
                  policyVersion: policy.version,
                  fields: {
                    ...fields,
                    title: fields.title.trim(),
                    description: fields.description.trim(),
                    dueAt: due ? new Date(due).toISOString() : null,
                  },
                  epoch: policy.epoch,
                  safetyVersion: policy.safetyVersion,
                  ...(!editingSeries && automation ? {automation} : {}),
                },
                undefined,
                hideTitle && !editingSeries
                  ? result =>
                      markCalendar(
                        householdId,
                        session.csrfToken,
                        schedule ? 'partnerSeries' : 'partnerTask',
                        String(result.seriesId ?? result.taskId),
                        true,
                      )
                  : undefined,
              );
            }}
          >
            {!editingSeries && <p className="muted">{t('guided.stepProgress', {current: giveStep + 1, total: 3})}</p>}
            {(!!editingSeries || giveStep === 0) && (
              <>
                <h3>{t('guided.assignedWhoWhat')}</h3>
                <Hint label={t('hint.more')}>{t('partner.giveHelp')}</Hint>
                {!editingSeries && (
                  <CalendarPrivacyField
                    language={language}
                    checked={hideTitle}
                    disabled={blocked}
                    onChange={setHideTitle}
                  />
                )}
                {!givers.length && !editingSeries ? (
                  <p>{t('partner.giveNone')}</p>
                ) : (
                  <label>
                    {t('partner.giveTo')}
                    <select
                      required
                      disabled={blocked || !!editingSeries}
                      value={assignee}
                      onChange={e => {
                        const p = givers.find(g => g.assigneeId === e.target.value);
                        setAssignee(e.target.value);
                        setPolicyId(p?.policyId ?? '');
                        setAutomation(null);
                      }}
                    >
                      <option value="">{t('partner.choosePerson')}</option>
                      {(editingSeries && chosen && !givers.includes(chosen) ? [...givers, chosen] : givers).map(p => (
                        <option key={p.policyId} value={p.assigneeId}>
                          {p.assigneeName || t('partner.unnamed')}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  {t('library.title')}
                  <input
                    required
                    maxLength={120}
                    disabled={blocked}
                    value={fields.title}
                    onChange={e => setFields({...fields, title: e.target.value})}
                  />
                </label>
                <label>
                  {t('catalog.body')}
                  <textarea
                    maxLength={500}
                    disabled={blocked}
                    value={fields.description}
                    onChange={e => setFields({...fields, description: e.target.value})}
                  />
                </label>
              </>
            )}
            {(!!editingSeries || giveStep === 1) && (
              <>
                <h3>{t('guided.assignedSchedule')}</h3>
                {listing?.scheduling && (
                  <ScheduleEditor
                    schedule={schedule}
                    onChange={setSchedule}
                    timeZone={timeZone}
                    disabled={blocked || !policyId}
                    language={language}
                  />
                )}
                {!schedule && (
                  <label>
                    {t('workspace.dueAt')}
                    <input
                      type="datetime-local"
                      max={maxDue}
                      disabled={blocked}
                      value={due}
                      onChange={e => setDue(e.target.value)}
                    />
                  </label>
                )}
                <label>
                  <input
                    type="checkbox"
                    disabled={blocked}
                    checked={!!fields.proofRequired}
                    onChange={e => setFields({...fields, proofRequired: e.target.checked})}
                  />
                  {t('partner.requirePhotoProof')}
                </label>
                <label>
                  {t('workspace.priority')}
                  <select
                    disabled={blocked}
                    value={fields.priority}
                    onChange={e => setFields({...fields, priority: e.target.value as PartnerFields['priority']})}
                  >
                    {(['low', 'normal', 'high'] as const).map(p => (
                      <option key={p} value={p}>
                        {t(
                          p === 'low'
                            ? 'workspace.priorityLow'
                            : p === 'high'
                              ? 'workspace.priorityHigh'
                              : 'workspace.priorityNormal',
                        )}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {(!!editingSeries || giveStep === 2) && (
              <>
                <h3>{t('guided.assignedOutcomes')}</h3>
                {!editingSeries && (
                  <>
                    <p>
                      {t('guided.assignedReview', {
                        title: fields.title,
                        person: chosen?.assigneeName || t('partner.unnamed'),
                      })}
                    </p>
                    {schedule ? (
                      <SeriesScheduleSummary schedule={schedule} language={language} format={format} />
                    ) : (
                      <p>
                        {due
                          ? t('guided.assignedDue', {due: formatTime(new Date(due), format, timeZone)})
                          : t('guided.noDueDate')}
                      </p>
                    )}
                    <p>{t(fields.proofRequired ? 'guided.proofRequired' : 'guided.proofNotRequired')}</p>
                  </>
                )}
                <TaskRewardPicker
                  householdId={householdId}
                  csrfToken={session.csrfToken}
                  language={language}
                  disabled={blocked}
                  value={fields.rewardSelection}
                  change={rewardSelection => {
                    const {rewardSelection: _previous, ...baseFields} = fields;
                    setFields(rewardSelection ? {...baseFields, rewardSelection} : baseFields);
                  }}
                />
                {listing?.scheduling && pointsSettings?.enabled === false && <p>{t('workspace.pointsDisabled')}</p>}
                {listing?.scheduling && (pointsSettings?.enabled !== false || fields.rewardPoints !== undefined) && (
                  <label>
                    {pointsSettings?.label ?? t('partner.rewardPoints')}
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      step={1}
                      disabled={blocked}
                      value={fields.rewardPoints ?? ''}
                      onChange={e => {
                        const {rewardPoints, ...base} = fields;
                        setFields(e.target.value === '' ? base : {...base, rewardPoints: Number(e.target.value)});
                      }}
                    />
                  </label>
                )}
                {!editingSeries && (
                  <AttachedAutomationEditor
                    householdId={householdId}
                    csrfToken={session.csrfToken}
                    language={language}
                    disabled={blocked}
                    value={automation}
                    onChange={setAutomation}
                    triggers={schedule || due ? ['taskDone', 'taskLate'] : ['taskDone']}
                    actions={
                      outcomeSubjects.includes(chosen?.assigneeId ?? '')
                        ? pointsSettings?.enabled === false
                          ? ['notice', 'reward', 'punishment', 'webhook']
                          : ['notice', 'pointsAdd', 'pointsTake', 'reward', 'punishment', 'webhook']
                        : ['notice']
                    }
                  />
                )}
              </>
            )}
            {!editingSeries && giveStep > 0 && (
              <button type="button" disabled={blocked} onClick={() => setGiveStep(giveStep - 1)}>
                {t('guided.back')}
              </button>
            )}
            {!editingSeries && giveStep < 2 ? (
              <button type="submit" disabled={blocked || !chosen || !fields.title.trim()}>
                {t('guided.continue')}
              </button>
            ) : (
              <button type="submit" disabled={blocked || !chosen || !fields.title.trim()}>
                {t(editingSeries ? 'partner.seriesEdit' : 'partner.give')}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => setFields(undefined)}>
              {t('onboarding.cancel')}
            </button>
          </form>
        </Layer>
      )}
      {fields && mode === 'offer' && (
        <Layer
          title={t('partner.prepare')}
          backLabel={t('nav.back')}
          onClose={() => setFields(undefined)}
          status={status}
        >
          <form
            className="document-editor"
            onSubmit={e => {
              e.preventDefault();
              if (!selected || !confirmed || !assignee) return;
              void change(
                schedule
                  ? editingSeries
                    ? 'partnerSeriesUpdate'
                    : 'partnerSeriesCreate'
                  : policyId
                    ? 'partnerAssign'
                    : 'partnerOffer',
                {
                  ...(schedule
                    ? {
                        schedule,
                        ...(editingSeries ? {seriesId: editingSeries.seriesId, version: editingSeries.version} : {}),
                      }
                    : {}),
                  ...(policyId ? {policyId, policyVersion: chosen?.version} : {}),
                  fields: {
                    ...fields,
                    title: fields.title.trim(),
                    description: fields.description.trim(),
                    dueAt: due ? new Date(due).toISOString() : null,
                  },
                  ...(!schedule
                    ? {
                        agreementId: selected.agreementId,
                        agreementVersion: selected.agreementVersion,
                        assigneeId: assignee,
                      }
                    : {}),
                  epoch: selected.epoch,
                  safetyVersion: selected.safetyVersion,
                  ...(!editingSeries && automation ? {automation} : {}),
                },
              );
            }}
          >
            {!choices.length && <p>{t('partner.noOptions')}</p>}
            <label>
              {t('partner.agreement')}
              <select
                required
                disabled={blocked}
                value={choice}
                onChange={e => {
                  setChoice(e.target.value);
                  setAssignee('');
                  setPolicyId('');
                  setConfirmed(false);
                  setAutomation(null);
                }}
              >
                <option value="">{t('partner.chooseAgreement')}</option>
                {choices.map(c => (
                  <option key={c.agreementId} value={c.agreementId}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('partner.assignee')}
              <select
                required
                disabled={blocked || !selected}
                value={assignee}
                onChange={e => {
                  setAssignee(e.target.value);
                  setPolicyId('');
                  setConfirmed(false);
                  setAutomation(null);
                }}
              >
                <option value="">{t('partner.chooseAssignee')}</option>
                {selected?.assignees.map(m => (
                  <option key={m.membershipId} value={m.membershipId}>
                    {m.name || m.membershipId}
                  </option>
                ))}
              </select>
            </label>
            {preferredPolicy && <p>{t('partner.preferredPolicy')}</p>}
            <label>
              {t('partner.assignmentMode')}
              <select
                disabled={blocked}
                value={policyId}
                onChange={e => {
                  setPolicyId(e.target.value);
                  setConfirmed(false);
                }}
              >
                <option value="">{t('partner.individualOffer')}</option>
                {availablePolicies.map(p => (
                  <option key={p.policyId} value={p.policyId}>
                    {t(p.mode === 'direct' ? 'partner.directPolicy' : 'partner.explicitPolicy')} {p.version}
                  </option>
                ))}
              </select>
            </label>
            {selected && (
              <p>
                {t('relationships.version')} <span>{selected.agreementVersion}</span>
              </p>
            )}
            <label>
              {t('library.title')}
              <input
                required
                maxLength={120}
                disabled={blocked}
                value={fields.title}
                onChange={e => setFields({...fields, title: e.target.value})}
              />
            </label>
            <label>
              {t('catalog.body')}
              <textarea
                maxLength={500}
                disabled={blocked}
                value={fields.description}
                onChange={e => setFields({...fields, description: e.target.value})}
              />
            </label>
            <TaskRewardPicker
              householdId={householdId}
              csrfToken={session.csrfToken}
              language={language}
              disabled={blocked}
              value={fields.rewardSelection}
              change={rewardSelection => {
                const {rewardSelection: _previous, ...baseFields} = fields;
                setFields(rewardSelection ? {...baseFields, rewardSelection} : baseFields);
              }}
            />
            {listing?.scheduling && pointsSettings?.enabled === false && <p>{t('workspace.pointsDisabled')}</p>}
            {listing?.scheduling && (pointsSettings?.enabled !== false || fields.rewardPoints !== undefined) && (
              <label>
                {pointsSettings?.label ?? t('partner.rewardPoints')}
                <input
                  type="number"
                  min={1}
                  max={10000}
                  step={1}
                  disabled={blocked}
                  value={fields.rewardPoints ?? ''}
                  onChange={e => {
                    const {rewardPoints, ...base} = fields;
                    setFields(e.target.value === '' ? base : {...base, rewardPoints: Number(e.target.value)});
                  }}
                />
              </label>
            )}
            {!editingSeries && (
              <AttachedAutomationEditor
                householdId={householdId}
                csrfToken={session.csrfToken}
                language={language}
                disabled={blocked}
                value={automation}
                onChange={setAutomation}
                triggers={schedule || due ? ['taskDone', 'taskLate'] : ['taskDone']}
                actions={
                  outcomeSubjects.includes(assignee)
                    ? pointsSettings?.enabled === false
                      ? ['notice', 'reward', 'punishment', 'webhook']
                      : ['notice', 'pointsAdd', 'pointsTake', 'reward', 'punishment', 'webhook']
                    : ['notice']
                }
              />
            )}
            <label>
              <input
                type="checkbox"
                disabled={blocked}
                checked={!!fields.proofRequired}
                onChange={e => setFields({...fields, proofRequired: e.target.checked})}
              />
              {t('partner.requirePhotoProof')}
            </label>
            <label>
              {t('workspace.priority')}
              <select
                disabled={blocked}
                value={fields.priority}
                onChange={e => setFields({...fields, priority: e.target.value as PartnerFields['priority']})}
              >
                {(['low', 'normal', 'high'] as const).map(p => (
                  <option key={p} value={p}>
                    {t(
                      p === 'low'
                        ? 'workspace.priorityLow'
                        : p === 'high'
                          ? 'workspace.priorityHigh'
                          : 'workspace.priorityNormal',
                    )}
                  </option>
                ))}
              </select>
            </label>
            {listing?.scheduling && (
              <ScheduleEditor
                schedule={schedule}
                onChange={setSchedule}
                timeZone={timeZone}
                disabled={blocked || !policyId}
                language={language}
              />
            )}
            {!schedule && (
              <label>
                {t('workspace.dueAt')}
                <input
                  type="datetime-local"
                  max={maxDue}
                  disabled={blocked}
                  value={due}
                  onChange={e => setDue(e.target.value)}
                />
              </label>
            )}
            {!schedule && <p>{t('partner.dueHelp')}</p>}
            <label>
              <input
                type="checkbox"
                disabled={blocked}
                checked={confirmed}
                onChange={e => setConfirmed(e.target.checked)}
              />
              {t('partner.shareConfirm')}
            </label>
            <button
              type="submit"
              disabled={blocked || !selected || !assignee || !confirmed || (!!schedule && !policyId)}
            >
              {t(policyId ? 'partner.assign' : 'partner.offer')}
            </button>
            <button type="button" disabled={busy} onClick={() => setFields(undefined)}>
              {t('onboarding.cancel')}
            </button>
            <fieldset disabled={blocked}>
              <legend>{t('partner.policySetup')}</legend>
              <Hint label={t('hint.more')}>{t('partner.policyHelp')}</Hint>
              <label>
                {t('partner.assignmentMode')}
                <select value={policyMode} onChange={e => setPolicyMode(e.target.value as 'direct' | 'explicit')}>
                  <option value="direct">{t('partner.directPolicy')}</option>
                  <option value="explicit">{t('partner.explicitPolicy')}</option>
                </select>
              </label>
              <button
                type="button"
                disabled={!selected || !assignee || !confirmed}
                onClick={() => {
                  if (selected)
                    void change('partnerPolicyPropose', {
                      agreementId: selected.agreementId,
                      agreementVersion: selected.agreementVersion,
                      assigneeId: assignee,
                      mode: policyMode,
                      epoch: selected.epoch,
                      safetyVersion: selected.safetyVersion,
                    });
                }}
              >
                {t('partner.proposePolicy')}
              </button>
            </fieldset>
            {choiceCursor && (
              <button
                type="button"
                disabled={blocked}
                onClick={() => {
                  void prepare(choiceCursor);
                }}
              >
                {t('partner.moreAgreements')}
              </button>
            )}
          </form>
        </Layer>
      )}
      {listing?.scheduling && (
        <SeriesList
          householdId={householdId}
          request={request}
          refresh={listing}
          blocked={blocked}
          language={language}
          format={format}
          actorId={listing.actorMembershipId}
          onCancel={series => {
            void change('partnerSeriesCancel', {seriesId: series.seriesId, version: series.version});
          }}
          onEdit={series => {
            if (givers.some(p => p.policyId === series.policyId)) give(undefined, series);
            else void prepare(undefined, series);
          }}
        />
      )}
      <details className="settings-group">
        <summary>{t('partner.advanced')}</summary>
        <Hint label={t('hint.more')}>{t('partner.advancedHelp')}</Hint>
        <button
          type="button"
          className="secondary"
          disabled={blocked}
          onClick={() => {
            void prepare();
          }}
        >
          {t('partner.offerTask')}
        </button>
        {listing?.policies && (
          <AssignmentPolicies
            policies={listing.policies}
            actorId={listing.actorMembershipId}
            blocked={blocked}
            language={language}
            onAction={(action, p) => {
              void change(action, {
                policyId: p.policyId,
                version: p.version,
                ...(action === 'partnerPolicyAccept' ? {epoch: p.epoch, safetyVersion: p.safetyVersion} : {}),
              });
            }}
          />
        )}
      </details>
      <ApprovalQueue
        householdId={householdId}
        csrfToken={session.csrfToken}
        language={language}
        format={format}
        timeZone={timeZone}
        refresh={refresh}
        blocked={blocked}
        onDecided={() => setRefresh(v => v + 1)}
      />
      {!listing && <p role="status">{t('partner.loading')}</p>}
      {listing && !listing.tasks?.length && <p>{t('partner.empty')}</p>}
      <ul className="task-list">
        {listing?.tasks?.map(task => (
          <li key={task.taskId}>
            <h3>{task.title}</h3>
            <p>{task.counterpart || t('partner.unnamed')}</p>
            <p>
              {t(
                task.availableAt &&
                  Date.parse(task.availableAt) > Date.now() &&
                  !['done', 'declined', 'cancelled'].includes(task.state)
                  ? 'partner.planned'
                  : states[task.state],
              )}
            </p>
            {task.availableAt && (
              <p>
                {t('partner.availableAt')}{' '}
                <time dateTime={task.availableAt}>{formatTime(new Date(task.availableAt), format, timeZone)}</time>
              </p>
            )}
            <p>{t(task.role === 'creator' ? 'partner.creatorRole' : 'partner.assigneeRole')}</p>
            {task.dueAt && <time dateTime={task.dueAt}>{formatTime(new Date(task.dueAt), format, timeZone)}</time>}
            <button
              type="button"
              disabled={blocked}
              onClick={() => {
                void inspect(task.taskId);
              }}
            >
              {t('partner.open')}
            </button>
          </li>
        ))}
      </ul>
      {detail && (
        <Layer title={detail.title} backLabel={t('nav.back')} onClose={() => setDetail(undefined)} status={status}>
          <article className="document-detail">
            <h3>{detail.title}</h3>
            {detail.sharedReward && (
              <section>
                <h4>{t('partner.catalogReward')}</h4>
                <p>{detail.sharedReward.title}</p>
                <p>{detail.sharedReward.description}</p>
              </section>
            )}
            {detail.rewardPoints && (
              <p>
                {pointsSettings?.label ?? t('partner.rewardPoints')} {detail.rewardPoints}
              </p>
            )}
            {detail.rewardPoints && detail.role === 'creator' && detail.state === 'done' && (
              <button
                type="button"
                disabled={blocked}
                onClick={() => {
                  if (window.confirm(t('partner.reversePointsConfirm')))
                    void change('partnerPointsReverse', {taskId: detail.taskId});
                }}
              >
                {t('partner.reversePoints')}
              </button>
            )}
            <p className="document-body">{detail.description}</p>
            <p>{detail.counterpart || t('partner.unnamed')}</p>
            <p>{t(states[detail.state])}</p>
            <details className="task-terms">
              <summary>{t('partner.termsSummary')}</summary>
              <p>
                {t('partner.agreement')} <span>{detail.agreementLabel}</span>{' '}
                <span className="muted">
                  {t('relationships.version')} {detail.agreementVersion}
                </span>
              </p>
              <p>
                {t(
                  detail.assignmentMode === 'direct'
                    ? 'partner.directPolicy'
                    : detail.assignmentMode === 'explicit'
                      ? 'partner.explicitPolicy'
                      : 'partner.individualOffer',
                )}
              </p>
              <p>{t('partner.fixedScope')}</p>
            </details>
            {!detail.eligible && <p>{t('partner.blocked')}</p>}
            <ApprovalRound approvals={detail.approvals} language={language} />
            {detail.proofRequired && (
              <p>
                {t(
                  detail.role === 'assignee' && missingRequiredProof(detail)
                    ? 'partner.proofRequired'
                    : 'partner.photoProofRequired',
                )}
              </p>
            )}
            {detail.role === 'assignee' &&
              ['assigned', 'accepted', 'in_progress', 'changes_requested'].includes(detail.state) && (
                <ProofAttach
                  householdId={householdId}
                  csrfToken={session.csrfToken}
                  taskId={detail.taskId}
                  proof={detail.proof}
                  language={language}
                  disabled={blocked}
                  onChanged={() => {
                    void inspect(detail.taskId);
                  }}
                />
              )}
            {detail.role === 'creator' && (
              <ProofViewer
                householdId={householdId}
                csrfToken={session.csrfToken}
                proof={detail.proof}
                language={language}
                format={format}
                timeZone={timeZone}
              />
            )}
            <div className="workspace-actions">
              {offeredActions.map(action => (
                <button
                  type="button"
                  key={action}
                  disabled={
                    blocked ||
                    (action === 'partnerSubmit' && missingRequiredProof(detail)) ||
                    (!detail.eligible && !['partnerCancel', 'partnerDecline'].includes(action))
                  }
                  onClick={() => {
                    if (action === 'partnerStart') {
                      void change(action, {
                        taskId: detail.taskId,
                        version: detail.version,
                        epoch: detail.epoch,
                        safetyVersion: detail.safetyVersion,
                      });
                    } else {
                      setConfirmAction(action);
                      setNote('');
                    }
                  }}
                >
                  {t(actions[action] ?? 'partner.open')}
                </button>
              ))}
              <button
                type="button"
                disabled={blocked}
                onClick={() => {
                  void inspect(detail.taskId);
                }}
              >
                {t('common.refresh')}
              </button>
            </div>
            {confirmAction && (
              <form
                className="notice"
                onSubmit={e => {
                  e.preventDefault();
                  void change(confirmAction, {
                    taskId: detail.taskId,
                    version: detail.version,
                    ...(!['partnerCancel', 'partnerDecline'].includes(confirmAction)
                      ? {epoch: detail.epoch, safetyVersion: detail.safetyVersion}
                      : {}),
                    ...(['partnerSubmit', 'partnerChanges'].includes(confirmAction) ? {note: note.trim()} : {}),
                  });
                }}
              >
                <p>{t(confirmAction === 'partnerReopen' ? 'partner.reopenNotice' : 'partner.confirmNotice')}</p>
                {['partnerSubmit', 'partnerChanges'].includes(confirmAction) && (
                  <label>
                    {t(confirmAction === 'partnerSubmit' ? 'partner.submission' : 'partner.feedback')}
                    <textarea
                      required
                      maxLength={500}
                      disabled={blocked}
                      value={note}
                      onChange={e => setNote(e.target.value)}
                    />
                  </label>
                )}
                <button
                  type="submit"
                  disabled={blocked || (confirmAction === 'partnerSubmit' && missingRequiredProof(detail))}
                >
                  {t(actions[confirmAction] ?? 'members.confirm')}
                </button>
                <button type="button" disabled={busy} onClick={() => setConfirmAction(undefined)}>
                  {t('onboarding.cancel')}
                </button>
              </form>
            )}
            <h4>{t('partner.history')}</h4>
            <ul>
              {detail.events.map(e => (
                <li key={e.version}>
                  <p>{t(actions[e.action] ?? 'partner.open')}</p>
                  <time dateTime={e.at}>{formatTime(new Date(e.at), format, timeZone)}</time>
                  <p className="document-body">{e.note}</p>
                </li>
              ))}
            </ul>
            {detail.nextEventCursor && (
              <button
                type="button"
                disabled={blocked}
                onClick={() => {
                  void inspect(detail.taskId, detail.nextEventCursor!);
                }}
              >
                {t('portal.more')}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => setDetail(undefined)}>
              {t('library.close')}
            </button>
          </article>
        </Layer>
      )}
      {listing?.nextCursor && (
        <button type="button" disabled={blocked} onClick={() => setCursor(listing.nextCursor!)}>
          {t('portal.more')}
        </button>
      )}
      {cursor && (
        <button type="button" disabled={blocked} onClick={() => setCursor(undefined)}>
          {t('workspace.firstPage')}
        </button>
      )}
      <button type="button" disabled={busy} onClick={() => setRefresh(v => v + 1)}>
        {t('common.refresh')}
      </button>
    </section>
  );
}

export function AssignmentPolicies({
  policies,
  actorId,
  blocked,
  language,
  onAction,
}: {
  policies: AssignmentPolicy[];
  actorId: string;
  blocked: boolean;
  language: string;
  onAction: (action: 'partnerPolicyAccept' | 'partnerPolicyRevoke', policy: AssignmentPolicy) => void;
}) {
  const t = createTranslator(language);
  return (
    <section>
      <h3>{t('partner.policySetup')}</h3>
      <Hint label={t('hint.more')}>{t('partner.policyHelp')}</Hint>
      <ul>
        {policies.map(p => (
          <li key={p.policyId}>
            <p>
              {p.agreementLabel}{' '}
              <span>
                {t('relationships.version')} {p.agreementVersion}
              </span>
            </p>
            <p>
              {t('partner.direction', {
                creator: p.creatorName || t('partner.unnamed'),
                assignee: p.assigneeName || t('partner.unnamed'),
              })}
            </p>
            <p>{t(p.mode === 'direct' ? 'partner.directPolicy' : 'partner.explicitPolicy')}</p>
            <p>
              {t(p.state === 'active' ? 'partner.policyActive' : 'partner.policyProposed')}{' '}
              <span>
                {t('relationships.version')} {p.version}
              </span>
            </p>
            {p.state === 'proposed' && p.assigneeId === actorId && (
              <button type="button" disabled={blocked} onClick={() => onAction('partnerPolicyAccept', p)}>
                {t('partner.adoptPolicy')}
              </button>
            )}
            <button type="button" disabled={blocked} onClick={() => onAction('partnerPolicyRevoke', p)}>
              {t('partner.revokePolicy')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ScheduleEditor({
  schedule,
  onChange,
  timeZone,
  disabled,
  language,
  personal = false,
}: {
  schedule?: TaskSchedule;
  onChange: (value: TaskSchedule | undefined) => void;
  timeZone: string;
  disabled: boolean;
  language: string;
  personal?: boolean;
}) {
  const t = createTranslator(language),
    [keptStart] = React.useState(schedule?.startDate || null),
    maxStart = useHorizonDate(keptStart);
  return (
    <fieldset disabled={disabled}>
      <legend>{t('partner.schedule')}</legend>
      {!personal && (
        <label>
          <input
            type="checkbox"
            checked={!!schedule}
            onChange={e =>
              onChange(
                e.target.checked
                  ? {
                      period: 'daily',
                      startDate: '',
                      endDate: null,
                      timeZone,
                      availableTime: '09:00',
                      dueMinutes: 60,
                      weekdays: [],
                    }
                  : undefined,
              )
            }
          />
          {t('partner.scheduleEnable')}
        </label>
      )}
      {schedule && (
        <>
          <Hint label={t('hint.more')}>{t(personal ? 'workspace.personalSeriesTiming' : 'partner.scheduleHelp')}</Hint>
          <label>
            {t('partner.period')}
            <select
              value={schedule.period}
              onChange={e => {
                const period = e.target.value as TaskSchedule['period'];
                onChange({...schedule, period, weekdays: period === 'weekly' ? [1] : []});
              }}
            >
              <option value="once">{t('partner.once')}</option>
              <option value="daily">{t('partner.daily')}</option>
              <option value="weekly">{t('partner.weekly')}</option>
            </select>
          </label>
          <label>
            {t('partner.startDate')}
            <input
              type="date"
              required
              max={maxStart}
              value={schedule.startDate}
              onChange={e => onChange({...schedule, startDate: e.target.value})}
            />
          </label>
          <label>
            {t('partner.endDate')}
            <input
              type="date"
              min={schedule.startDate}
              value={schedule.endDate ?? ''}
              onChange={e => onChange({...schedule, endDate: e.target.value || null})}
            />
          </label>
          <TimeZoneField
            language={language}
            label="partner.zone"
            value={schedule.timeZone}
            disabled={disabled}
            onChange={zone => onChange({...schedule, timeZone: zone})}
          />
          <label>
            {t('partner.availableAt')}
            <input
              type="time"
              required
              value={schedule.availableTime}
              onChange={e => onChange({...schedule, availableTime: e.target.value})}
            />
          </label>
          <label>
            {t('partner.dueMinutes')}
            <input
              type="number"
              required
              min={1}
              max={10080}
              value={schedule.dueMinutes}
              onChange={e => onChange({...schedule, dueMinutes: Number(e.target.value)})}
            />
          </label>
          {schedule.period === 'weekly' && (
            <fieldset>
              <legend>{t('partner.weekdays')}</legend>
              {(
                [
                  'partner.monday',
                  'partner.tuesday',
                  'partner.wednesday',
                  'partner.thursday',
                  'partner.friday',
                  'partner.saturday',
                  'partner.sunday',
                ] as const
              ).map((key, i) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={schedule.weekdays.includes(i + 1)}
                    onChange={e =>
                      onChange({
                        ...schedule,
                        weekdays: e.target.checked
                          ? [...schedule.weekdays, i + 1].sort()
                          : schedule.weekdays.filter(d => d !== i + 1),
                      })
                    }
                  />
                  {t(key)}
                </label>
              ))}
            </fieldset>
          )}
        </>
      )}
    </fieldset>
  );
}

function SeriesList({
  householdId,
  request,
  refresh,
  blocked,
  language,
  format,
  actorId,
  onCancel,
  onEdit,
}: {
  householdId: string;
  request: (action: PartnerAction, input: Record<string, unknown>, signal: AbortSignal) => Promise<PartnerResult>;
  refresh: PartnerResult;
  blocked: boolean;
  language: string;
  format: string;
  actorId: string;
  onCancel: (series: TaskSeries) => void;
  onEdit: (series: TaskSeries) => void;
}) {
  const t = createTranslator(language),
    [result, setResult] = useState<PartnerResult>(),
    [cursor, setCursor] = useState<string>(),
    [error, setError] = useState<MessageKey>(),
    frozen = usePlanFrozen(householdId, refresh);
  useEffect(() => {
    let stale = false;
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 12000);
    void request(
      'partnerSeriesList',
      {operationId: crypto.randomUUID(), ...(cursor ? {after: cursor} : {})},
      controller.signal,
    )
      .then(current => {
        if (!stale) {
          setResult(current);
          setError(undefined);
        }
      })
      .catch(reason => {
        if (!stale) {
          setResult(undefined);
          setError(failure(reason));
        }
      })
      .finally(() => clearTimeout(deadline));
    return () => {
      stale = true;
      controller.abort();
      clearTimeout(deadline);
    };
  }, [refresh, cursor]); // eslint-disable-line react-hooks/exhaustive-deps -- householdId and session stay fixed while mounted (the workspace is keyed by them); helpers recreated each render must not retrigger the load
  const stateKeys = {
    active: 'partner.seriesActive',
    blocked: 'partner.seriesBlocked',
    finished: 'partner.seriesFinished',
    cancelled: 'partner.cancelled',
  } as const;
  return (
    <section>
      <h3>{t('partner.series')}</h3>
      <Hint label={t('hint.more')}>{t('partner.editScheduleHelp')}</Hint>
      {error && <PlanAlert error={error} householdId={householdId} language={language} />}
      <ul>
        {result?.series?.map(s => (
          <li key={s.seriesId}>
            <h4>
              {s.fields.title}
              {frozen.has(s.seriesId) && <PlanPaused language={language} />}
            </h4>
            <p>{t(stateKeys[s.state])}</p>
            <SeriesScheduleSummary schedule={s.schedule} language={language} format={format} />
            {s.state !== 'cancelled' && (
              <>
                <button type="button" disabled={blocked} onClick={() => onCancel(s)}>
                  {t('partner.seriesCancel')}
                </button>
                {s.creatorId === actorId && (
                  <button type="button" disabled={blocked} onClick={() => onEdit(s)}>
                    {t('partner.seriesEdit')}
                  </button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {result?.nextCursor && (
        <button type="button" disabled={blocked} onClick={() => setCursor(result.nextCursor!)}>
          {t('portal.more')}
        </button>
      )}
      {cursor && (
        <button type="button" disabled={blocked} onClick={() => setCursor(undefined)}>
          {t('workspace.firstPage')}
        </button>
      )}
    </section>
  );
}

export function SeriesScheduleSummary({
  schedule,
  language,
  format,
}: {
  schedule: TaskSchedule;
  language: string;
  format: string;
}) {
  const t = createTranslator(language);
  const dateFormat = new Intl.DateTimeFormat(format, {dateStyle: 'medium', timeZone: 'UTC'});
  const timeFormat = new Intl.DateTimeFormat(format, {timeStyle: 'short', timeZone: 'UTC'});
  const weekdayFormat = new Intl.DateTimeFormat(format, {weekday: 'long', timeZone: 'UTC'});
  const listFormat = new Intl.ListFormat(format);
  const durationFormat = new Intl.NumberFormat(format, {style: 'unit', unit: 'minute', unitDisplay: 'long'});
  const periodKeys = {once: 'partner.once', daily: 'partner.daily', weekly: 'partner.weekly'} as const;
  const start = new Date(schedule.startDate + 'T00:00:00Z');
  return (
    <dl>
      <dt>{t('partner.period')}</dt>
      <dd>{t(periodKeys[schedule.period])}</dd>
      {schedule.period === 'weekly' && (
        <>
          <dt>{t('partner.weekdays')}</dt>
          <dd>
            {listFormat.format(schedule.weekdays.map(day => weekdayFormat.format(new Date(Date.UTC(2024, 0, day)))))}
          </dd>
        </>
      )}
      <dt>{t('partner.startDate')}</dt>
      <dd>
        <time dateTime={schedule.startDate}>{dateFormat.format(start)}</time>
      </dd>
      {schedule.endDate && (
        <>
          <dt>{t('partner.seriesEndDate')}</dt>
          <dd>
            <time dateTime={schedule.endDate}>{dateFormat.format(new Date(schedule.endDate + 'T00:00:00Z'))}</time>
          </dd>
        </>
      )}
      <dt>{t('partner.availableAt')}</dt>
      <dd>
        <time dateTime={schedule.availableTime}>
          {timeFormat.format(new Date('2024-01-01T' + schedule.availableTime + ':00Z'))}
        </time>{' '}
        {schedule.timeZone}
      </dd>
      <dt>{t('partner.seriesDueAfter')}</dt>
      <dd>{durationFormat.format(schedule.dueMinutes)}</dd>
    </dl>
  );
}
