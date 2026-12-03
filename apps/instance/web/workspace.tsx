import {IntegrationsPanel} from './integrations.js';
import {TimeZoneField} from './time-zone-field.js';
import {PlanHorizonProvider, useHorizonDateTime} from './plan-horizon.js';
import {useWorkspaceChanges} from './workspace-changes.js';
import {PersonalSeriesPanel} from './personal-series.js';
import {SharedCheckins} from './shared-checkins.js';
import {PartnerPanel} from './partner.js';
import {CatalogPanel} from './catalog.js';
import {RoutinesPanel} from './routines.js';
import {LibraryPanel} from './library.js';
import React, {useEffect, useRef, useState} from 'react';
import {createTranslator, formatTime, type MessageKey} from '../../../packages/i18n/index.js';
import type {
  PointsSettings,
  TaskDetail,
  TaskFields,
  TaskSummary,
  WorkspaceResult,
} from '../../../packages/auth/workspace.js';
import {SafetyProvider} from './consent.js';
import {Relationships} from './relationships.js';
import {InvitationManager} from './invitations.js';
import {MemberAdministration} from './members.js';
import {Hint, Icon, Layer, Sheet, navigate, useLocation, type IconName, useFleetingNotice} from './navigation.js';
import {QuickAdd, type QuickKind} from './quick-add.js';
import {Skeleton, TodayCheckins, TodayHabits} from './today-habits.js';
import {SwipeRow, UndoToast, useUndoable} from './swipe.js';
import {DynamicSwitcher} from './dynamic-switcher.js';
import {Attention, ExchangeView, Overview, ReviewsView, TermsForm, useExchange, useTerms} from './exchange.js';
import {AuthorityView, PointsStepper, OutcomeActions, useAuthority} from './authority.js';
import {TodayAssignedHabits, useAssignedHabits} from './assigned-habits.js';
import {NoticesView, useNotices} from './notices.js';
import {BoardView, useProgress} from './progress.js';
import {ShopView} from './shop.js';
import {GettingStarted} from './start.js';
import {TodaySharedTasks} from './today-shared-tasks.js';
import {CalendarPrivacyField, PlannerView, WeekGlance, markCalendar} from './planner.js';
import {PlanNotice, PlanPanel, PlanAlert} from './plans.js';
import {AutomationsView} from './automations.js';
import {AttachedAutomationEditor} from './attached-automation.js';
import {TemplatesView} from './templates.js';
import {TodayHeader} from './today-header.js';
import {TimeMark} from './time-mark.js';
import {HouseholdIconPicker, HouseholdMark, type IconChoice} from './household-icon.js';
import {isHouseholdColor, isHouseholdIcon} from '../../../packages/auth/household-icon.js';
import type {AuthorityResult} from '../../../packages/auth/authority.js';
import type {AttachedAutomationConfig} from '../../../packages/auth/automation.js';
type View =
  | 'calendar'
  | 'home'
  | 'habits'
  | 'checkins'
  | 'rewards'
  | 'participantTasks'
  | 'rules'
  | 'notes'
  | 'tasks'
  | 'dynamic'
  | 'members'
  | 'settings'
  | 'relationships'
  | 'safety'
  | 'exchange'
  | 'overview'
  | 'reviews'
  | 'authority'
  | 'notices'
  | 'board'
  | 'shop'
  | 'automations'
  | 'templates';
type Tab = 'home' | 'tasks' | 'rewards' | 'dynamic';
type Draft = {action: string; body: Record<string, unknown>};
const views: readonly View[] = [
  'calendar',
  'home',
  'habits',
  'checkins',
  'rewards',
  'participantTasks',
  'rules',
  'notes',
  'tasks',
  'dynamic',
  'members',
  'settings',
  'relationships',
  'safety',
  'exchange',
  'overview',
  'reviews',
  'authority',
  'notices',
  'board',
  'shop',
  'automations',
  'templates',
];
const labels: Record<View, MessageKey> = {
  calendar: 'planner.title',
  home: 'workspace.home',
  tasks: 'workspace.mine',
  habits: 'routines.habits',
  checkins: 'routines.checkinsTitle',
  rewards: 'catalog.title',
  participantTasks: 'partner.title',
  rules: 'library.guidance',
  notes: 'library.notes',
  dynamic: 'workspace.dynamic',
  members: 'workspace.invite',
  settings: 'workspace.settings',
  relationships: 'workspace.relationships',
  safety: 'workspace.safety',
  exchange: 'exchange.title',
  overview: 'overview.title',
  reviews: 'reviews.title',
  authority: 'authority.title',
  notices: 'notices.title',
  board: 'board.title',
  shop: 'shop.title',
  automations: 'automation.title',
  templates: 'templates.title',
};
// Four tabs around the central add button (layout proposal, 3 December 2026). Habits and the library moved
// into Dynamic; Today shows the habits that need a count.
const tabs: {tab: Tab; view: View; label: MessageKey; icon: IconName}[] = [
  {tab: 'home', view: 'home', label: 'workspace.home', icon: 'today'},
  {tab: 'tasks', view: 'tasks', label: 'workspace.tasks', icon: 'tasks'},
  {tab: 'rewards', view: 'shop', label: 'workspace.rewardsTab', icon: 'rewards'},
  {tab: 'dynamic', view: 'dynamic', label: 'workspace.dynamic', icon: 'dynamic'},
];
const tabOf = (view: View): Tab =>
  view === 'tasks' || view === 'participantTasks' || view === 'calendar'
    ? 'tasks'
    : view === 'shop' || view === 'rewards'
      ? 'rewards'
      : view === 'home'
        ? 'home'
        : 'dynamic';
/** Views shown as segments of one screen; the first view opens the group. */
const segmentGroups: View[][] = [
  ['tasks', 'participantTasks', 'calendar'],
  ['shop', 'rewards'],
  ['habits', 'checkins'],
  ['rules', 'notes'],
];
const segmentsOf = (view: View) => segmentGroups.find(group => group.includes(view));
type CustomTerms = Partial<Record<'tasks' | 'routines' | 'library' | 'dynamic', string>> | undefined;
// Kept outside the workspace component: its size is already close to the compiler's control-flow limit (#72).
const customTabLabel = (tab: Tab, terms: CustomTerms) =>
  tab === 'tasks' || tab === 'dynamic' ? terms?.[tab] : undefined;
/** The household's own words for Routines and Library name the Habits and Rules entries in the Dynamic menu. */
const customViewLabel = (view: View, terms: CustomTerms) =>
  view === 'habits' ? terms?.routines : view === 'rules' ? terms?.library : undefined;
const menu: View[] = [
  'habits',
  'rules',
  'authority',
  'overview',
  'board',
  'exchange',
  'automations',
  'members',
  'relationships',
  'templates',
  'reviews',
  'safety',
  'settings',
];
const additions: {view: View; label: MessageKey; quick?: QuickKind; query?: string}[] = [
  {view: 'tasks', label: 'workspace.addPrivateTask', quick: 'task'},
  {view: 'participantTasks', label: 'workspace.addSharedTask', query: '&give=any'},
  {view: 'habits', label: 'routines.habits', quick: 'habit'},
  {view: 'checkins', label: 'routines.checkinsTitle'},
  {view: 'notes', label: 'library.notes', quick: 'note'},
  {view: 'rules', label: 'library.guidance'},
  {view: 'rewards', label: 'catalog.title'},
  {view: 'exchange', label: 'exchange.new'},
  {view: 'templates', label: 'templates.title'},
];
const priorities: Record<TaskFields['priority'], MessageKey> = {
  low: 'workspace.priorityLow',
  normal: 'workspace.priorityNormal',
  high: 'workspace.priorityHigh',
};
const filters: Record<string, MessageKey> = {
  open: 'workspace.open',
  done: 'workspace.done',
  archived: 'workspace.archived',
};
const errorKey = (key: unknown): MessageKey =>
  (
    [
      'workspace.invalid',
      'workspace.denied',
      'workspace.conflict',
      'workspace.capacity',
      'workspace.horizon',
      'workspace.paused',
      'workspace.unavailable',
      'errors.rateLimited',
      'errors.request',
    ] as unknown[]
  ).includes(key)
    ? (key as MessageKey)
    : 'workspace.unavailable';
const blank = (): TaskFields => ({
  title: '',
  description: '',
  priority: 'normal',
  dueAt: null,
  assignment: 'unassigned',
});
/** The dynamic's workspace, with its plan horizon available to every date field inside. */
export function HouseholdWorkspace(props: Parameters<typeof HouseholdWorkspaceView>[0]) {
  return (
    <PlanHorizonProvider householdId={props.householdId}>
      <HouseholdWorkspaceView {...props} />
    </PlanHorizonProvider>
  );
}
type SettingsDraft = {name: string; timeZone: string; version: string} & IconChoice;
/** The settings form's starting values; a dynamic without an icon (or with an unknown one) shows the initial. */
function settingsOf(h: NonNullable<WorkspaceResult['household']>): SettingsDraft {
  const chosen = isHouseholdIcon(h.icon) && isHouseholdColor(h.iconColor);
  return {
    name: h.name,
    timeZone: h.timeZone,
    version: h.version,
    icon: chosen ? (h.icon as IconChoice['icon']) : null,
    iconColor: chosen ? (h.iconColor as IconChoice['iconColor']) : null,
  };
}
/** The dynamic's name, time zone and icon; owners and administrators only. */
function SettingsForm({
  household: h,
  draft,
  blocked,
  language,
  onDraft,
  onSave,
}: {
  household: NonNullable<WorkspaceResult['household']>;
  draft: SettingsDraft | undefined;
  blocked: boolean;
  language: string;
  onDraft: (update: (old: SettingsDraft | undefined) => SettingsDraft) => void;
  onSave: (value: SettingsDraft) => void;
}) {
  const t = createTranslator(language),
    current = draft ?? settingsOf(h);
  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        onSave(current);
      }}
    >
      <label>
        {t('onboarding.name')}
        <input
          required
          maxLength={120}
          disabled={blocked}
          value={current.name}
          onChange={e => onDraft(old => ({...(old ?? settingsOf(h)), name: e.target.value}))}
        />
      </label>
      <TimeZoneField
        language={language}
        label="workspace.timeZone"
        disabled={blocked}
        value={current.timeZone}
        onChange={zone => onDraft(old => ({...(old ?? settingsOf(h)), timeZone: zone}))}
      />
      <Hint label={t('hint.more')}>{t('workspace.timeZoneHelp')}</Hint>
      <HouseholdIconPicker
        name={current.name}
        value={current}
        disabled={blocked}
        language={language}
        onChange={choice => onDraft(old => ({...(old ?? settingsOf(h)), ...choice}))}
      />
      <button type="submit" disabled={blocked}>
        {t('workspace.saveSettings')}
      </button>
    </form>
  );
}
/** A sub's own balance, shown in the top bar while they have an active Dom link; it opens the shop. */
function subPoints(authority: AuthorityResult | undefined, format: string) {
  if (
    !authority?.links?.some(link => link.role === 'sub' && link.state === 'active') ||
    authority.myPoints === undefined
  )
    return undefined;
  return new Intl.NumberFormat(format).format(BigInt(authority.myPoints));
}
/** Dynamic switcher, notifications, the safety shield (always visible) and the profile avatar. */
function AppBar({
  householdId,
  name,
  language,
  view,
  unread,
  paused,
  avatar,
  onGo,
  points,
  icon,
  iconColor,
}: {
  householdId: string;
  name: string;
  icon?: string | null;
  iconColor?: string | null;
  language: string;
  view: View;
  unread: boolean;
  paused: boolean;
  avatar: React.ReactNode;
  points?: string;
  onGo: (view: View) => void;
}) {
  const t = createTranslator(language);
  return (
    <header className="app-bar">
      <DynamicSwitcher householdId={householdId} name={name} language={language} icon={icon} iconColor={iconColor} />
      <div className="app-bar-actions">
        {points !== undefined && (
          <button
            type="button"
            className="points-pill"
            aria-label={t('workspace.pointsBalance', {points})}
            onClick={() => onGo('shop')}
          >
            <span className="points-mark" aria-hidden="true" />
            {points}
          </button>
        )}
        <button
          type="button"
          className="icon-button bell"
          aria-label={t('notices.title')}
          aria-pressed={view === 'notices'}
          onClick={() => onGo('notices')}
        >
          <Icon name="bell" />
          {unread && <span className="dot" aria-label={t('notices.unread')} />}
        </button>
        <button
          type="button"
          className={'icon-button shield' + (paused ? ' alert' : '')}
          aria-label={t('workspace.safety')}
          aria-pressed={view === 'safety'}
          onClick={() => onGo('safety')}
        >
          <Icon name="shield" />
        </button>
        {avatar}
      </div>
    </header>
  );
}
/** Four tabs with the add button in the middle; a side rail from 900 px (style.css). */
function BottomNav({
  current,
  label,
  language,
  unreadTasks,
  onGo,
  onAdd,
}: {
  current: Tab;
  label: (item: {tab: Tab; label: MessageKey}) => string;
  language: string;
  unreadTasks: boolean;
  onGo: (view: View) => void;
  onAdd: () => void;
}) {
  const t = createTranslator(language);
  return (
    <nav className="bottom-nav" aria-label={t('workspace.navigation')}>
      {tabs.map((item, index) => (
        <React.Fragment key={item.tab}>
          {index === 2 && (
            <button type="button" className="nav-add" onClick={onAdd}>
              <Icon name="plus" />
              <span>{t('workspace.add')}</span>
            </button>
          )}
          <button
            type="button"
            aria-current={current === item.tab ? 'page' : undefined}
            onClick={() => onGo(item.view)}
          >
            <Icon name={item.icon} />
            <span>{label(item)}</span>
            {item.tab === 'tasks' && unreadTasks && <span className="dot" aria-label={t('inbox.unreadBadge')} />}
          </button>
        </React.Fragment>
      ))}
    </nav>
  );
}

function HouseholdWorkspaceView({
  householdId,
  session,
  language,
  format,
  personalTimeZone,
  avatar,
  onLeave,
  children,
}: {
  householdId: string;
  session: {account: {id: string; displayName: string}; csrfToken: string};
  language: string;
  format: string;
  personalTimeZone: string;
  avatar: React.ReactNode;
  onLeave: () => void;
  children: React.ReactNode;
}) {
  const {search} = useLocation(),
    requested = new URLSearchParams(search).get('view') as View | null,
    view: View = requested && views.includes(requested) ? requested : 'home';
  const [exchangeReload, setExchangeReload] = useState(0),
    [termsReload, setTermsReload] = useState(0);
  const [authorityReload, setAuthorityReload] = useState(0);
  const exchange = useExchange(householdId, exchangeReload),
    terms = useTerms(householdId, termsReload),
    authority = useAuthority(householdId, authorityReload);
  const assignedHabits = useAssignedHabits(householdId, authorityReload);
  const [noticeReload, setNoticeReload] = useState(0),
    notices = useNotices(householdId, noticeReload);
  const progress = useProgress(
    householdId,
    authorityReload + ':' + noticeReload + ':' + (view === 'board' || view === 'overview' ? view : ''),
  );
  const refreshAll = () => {
    window.dispatchEvent(new Event('pactaris:refreshChanges'));
    setExchangeReload(v => v + 1);
    setAuthorityReload(v => v + 1);
    setNoticeReload(v => v + 1);
    setRefresh(v => v + 1);
  };
  const [adding, setAdding] = useState<QuickKind | 'menu'>(),
    [habitsReload, setHabitsReload] = useState(0),
    pendingEditor = useRef<{fields: TaskFields} | undefined>(undefined);
  const t = createTranslator(language),
    [data, setData] = useState<WorkspaceResult>(),
    [filter, setFilter] = useState('open'),
    [cursor, setCursor] = useState<string>(),
    [refresh, setRefresh] = useState(0),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<MessageKey>(),
    [notice, setNotice] = useState<MessageKey>(),
    [draft, setDraft] = useState<Draft>(),
    [editor, setEditor] = useState<{fields: TaskFields; taskId?: string; version?: string}>(),
    [settings, setSettings] = useState<SettingsDraft>();
  useFleetingNotice(notice, () => setNotice(undefined));
  const [pointsDraft, setPointsDraft] = useState<PointsSettings & {version: string}>();
  const activeWrite = useRef(false),
    base = '/api/households/' + householdId + '/workspace';
  const currentHousehold = useRef(householdId);
  currentHousehold.current = householdId;
  useWorkspaceChanges(householdId, topics => {
    if (topics.includes('workspace')) setRefresh(v => v + 1);
    if (topics.includes('notices')) {
      setAuthorityReload(v => v + 1);
      setNoticeReload(v => v + 1);
      void fetch(`/api/households/${householdId}/workspace/unread`, {cache: 'no-store'})
        .then(async r => {
          if (!r.ok) return;
          const data = (await r.json()) as {hasUnreadTaskInbox?: unknown};
          if (currentHousehold.current === householdId && typeof data.hasUnreadTaskInbox === 'boolean')
            setData(current =>
              current ? {...current, hasUnreadTaskInbox: data.hasUnreadTaskInbox as boolean} : current,
            );
        })
        .catch(() => {});
    }
    if (topics.includes('tasks')) {
      setAuthorityReload(v => v + 1);
      setNoticeReload(v => v + 1);
      window.dispatchEvent(new CustomEvent('pactaris:taskChanges', {detail: householdId}));
    }
    if (topics.includes('routines')) {
      setHabitsReload(v => v + 1);
      window.dispatchEvent(new CustomEvent('pactaris:routineChanges', {detail: householdId}));
    }
    if (topics.includes('library'))
      window.dispatchEvent(new CustomEvent('pactaris:libraryChanges', {detail: householdId}));
    if (topics.includes('catalog'))
      window.dispatchEvent(new CustomEvent('pactaris:catalogChanges', {detail: householdId}));
    if (topics.includes('dynamic')) {
      setExchangeReload(v => v + 1);
      setAuthorityReload(v => v + 1);
      setTermsReload(v => v + 1);
      setNoticeReload(v => v + 1);
      window.dispatchEvent(new CustomEvent('pactaris:dynamicChanges', {detail: householdId}));
    }
  });

  useEffect(() => {
    let stopped = false,
      active: AbortController | undefined,
      timer: ReturnType<typeof setTimeout> | undefined;
    let retryAt = 0,
      terminal = false;

    function suspend() {
      clearTimeout(timer);
      const controller = active;
      active = undefined;
      controller?.abort();
    }

    async function load(unreadOnly = false) {
      if (stopped || terminal || document.hidden || active) return;
      if (!navigator.onLine) {
        setLoading(false);
        setData(undefined);
        setError('workspace.offline');
        return;
      }
      if (retryAt > Date.now()) {
        timer = setTimeout(() => void load(unreadOnly), retryAt - Date.now());
        return;
      }
      const controller = new AbortController();
      active = controller;
      const deadline = setTimeout(() => controller.abort(), 12000);
      try {
        const url = unreadOnly ? base + '/unread' : base + '?filter=' + filter + (cursor ? '&after=' + cursor : '');
        const response = await fetch(url, {cache: 'no-store', signal: controller.signal});
        const result = await response.json();
        if (active !== controller) return;
        if (response.status === 429) {
          const header = response.headers.get('Retry-After');
          const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header ?? '') - Date.now();
          retryAt = Date.now() + Math.max(60000, Number.isFinite(delay) ? Math.min(delay, 3600000) : 0);
        }
        if (response.status === 401 || response.status === 404) terminal = true;
        if (!response.ok) throw result;
        if (unreadOnly) {
          if (typeof result.hasUnreadTaskInbox !== 'boolean') throw Error('workspace.unread');
          setData(current => (current ? {...current, hasUnreadTaskInbox: result.hasUnreadTaskInbox} : current));
        } else {
          setData(result);
          setError(undefined);
        }
      } catch (error) {
        if (active === controller) {
          if (unreadOnly && !terminal) {
            setData(current => (current ? {...current, hasUnreadTaskInbox: false} : current));
          } else {
            setData(undefined);
            setError(errorKey((error as {messageKey?: string})?.messageKey));
          }
        }
      } finally {
        clearTimeout(deadline);
        if (active === controller) {
          active = undefined;
          setLoading(false);
          if (!terminal) timer = setTimeout(() => void load(false), Math.max(300000, retryAt - Date.now()));
        }
      }
    }
    function connectionChanged() {
      if (document.hidden || !navigator.onLine) suspend();
      else clearTimeout(timer);
      void load();
    }

    void load();
    document.addEventListener('visibilitychange', connectionChanged);
    window.addEventListener('online', connectionChanged);
    window.addEventListener('offline', connectionChanged);
    return () => {
      stopped = true;
      suspend();
      document.removeEventListener('visibilitychange', connectionChanged);
      window.removeEventListener('online', connectionChanged);
      window.removeEventListener('offline', connectionChanged);
    };
  }, [base, filter, cursor, refresh]);
  async function readTask(id: string) {
    setBusy(true);
    const controller = new AbortController(),
      deadline = setTimeout(() => controller.abort(), 12000);
    try {
      const r = await fetch(base + '/taskRead', {
          method: 'POST',
          cache: 'no-store',
          signal: controller.signal,
          headers: {'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken},
          body: JSON.stringify({operationId: crypto.randomUUID(), taskId: id}),
        }),
        result = await r.json();
      if (!r.ok) throw result;
      const task = result.task as TaskDetail;
      setEditor({
        taskId: task.taskId,
        version: task.version,
        fields: {
          title: task.title,
          description: task.description,
          priority: task.priority,
          dueAt: task.dueAt,
          assignment: task.assignment,
        },
      });
    } catch (e) {
      setError(errorKey((e as {messageKey?: string})?.messageKey));
    } finally {
      clearTimeout(deadline);
      setBusy(false);
    }
  }
  async function change(
    action: string,
    input: Record<string, unknown>,
    retry?: Draft,
    after?: (result: Record<string, unknown>, body: Record<string, unknown>) => Promise<boolean>,
  ) {
    if (activeWrite.current || (!retry && draft)) return;
    activeWrite.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    const request = retry ?? {action, body: {operationId: crypto.randomUUID(), ...input}},
      controller = new AbortController(),
      deadline = setTimeout(() => controller.abort(), 15000);
    setDraft(request);
    try {
      const r = await fetch(base + '/' + request.action, {
          method: 'POST',
          signal: controller.signal,
          headers: {'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken},
          body: JSON.stringify(request.body),
        }),
        result = await r.json();
      if (!r.ok) {
        setError(errorKey(result.messageKey));
        if (r.status < 500) setDraft(undefined);
        else setNotice('workspace.unknown');
        return;
      }
      const followed = !after || (await after(result, request.body));
      setDraft(undefined);
      setEditor(undefined);
      setSettings(undefined);
      setPointsDraft(undefined);
      setNotice(followed ? 'workspace.confirmed' : 'calendar.markFailed');
      setRefresh(v => v + 1);
    } catch {
      setNotice('workspace.unknown');
    } finally {
      clearTimeout(deadline);
      activeWrite.current = false;
      setBusy(false);
    }
  }
  const h = data?.household,
    blocked = busy || !!draft,
    safety = h ? {epoch: h.epoch, memberEpoch: h.memberEpoch} : {};
  const tabLabel = (item: {tab: Tab; label: MessageKey}) => customTabLabel(item.tab, terms?.terms) || t(item.label),
    viewLabel = (v: View) => customViewLabel(v, terms?.terms) || t(labels[v]);
  const subjects = (authority.data?.powers ?? []).length > 0 || (exchange.data?.people ?? []).some(p => p.subject);
  function go(value: View) {
    navigate('/households/' + householdId + (value === 'home' ? '' : '?view=' + value));
  }
  useEffect(() => {
    setEditor(pendingEditor.current);
    pendingEditor.current = undefined;
    setSettings(undefined);
    setCursor(undefined);
    if (view === 'home') setFilter('open');
  }, [view]);
  function back() {
    if (window.history.length > 1) window.history.back();
    else go('dynamic');
  }
  const tab = tabOf(view),
    segment = segmentsOf(view),
    sub = tab === 'dynamic' && view !== 'dynamic';
  const {pending, schedule, undo} = useUndoable(),
    pendingKind = useRef<'taskComplete' | 'taskArchive'>('taskArchive');
  function later(task: TaskSummary, action: 'taskComplete' | 'taskArchive') {
    pendingKind.current = action;
    const input = {taskId: task.taskId, version: task.version, ...(action === 'taskComplete' ? safety : {})};
    schedule({
      id: task.taskId,
      message: t(action === 'taskComplete' ? 'tasks.completed' : 'tasks.archived'),
      run: () => {
        void change(action, input);
      },
    });
  }
  const visible = (task: TaskSummary) => task.taskId !== pending?.id;
  // While a completion or archive waits for its undo window, the counters already show its effect.
  const pendingTask = pending ? data?.tasks?.find(task => task.taskId === pending.id) : undefined;
  const count = (k: 'open' | 'overdue' | 'done') => {
    const base = data?.counts?.[k] ?? 0;
    if (!pendingTask || pendingTask.state !== 'open') return base;
    if (k === 'open' || (k === 'overdue' && !!pendingTask.dueAt && Date.parse(pendingTask.dueAt) < Date.now()))
      return Math.max(0, base - 1);
    return k === 'done' && pendingKind.current === 'taskComplete' ? base + 1 : base;
  };
  const today = data?.tasks?.filter(task => task.state === 'open' && visible(task)).slice(0, 5) ?? [];
  function row(task: TaskSummary, compact: boolean) {
    const open = task.state === 'open',
      self = task.assignment === 'self';
    return (
      <SwipeRow
        key={task.taskId}
        className={compact ? undefined : 'task-card'}
        onRight={open && self && !blocked ? () => later(task, 'taskComplete') : undefined}
        rightLabel={t('workspace.complete')}
        onLeft={task.state !== 'archived' && !blocked ? () => later(task, 'taskArchive') : undefined}
        leftLabel={t('workspace.archive')}
      >
        {compact && <TimeMark due={task.dueAt} format={format} timeZone={h?.timeZone ?? 'UTC'} language={language} />}
        <button
          type="button"
          className="row-main"
          disabled={!open || blocked}
          onClick={() => {
            void readTask(task.taskId);
          }}
        >
          <span className="grow">
            <span className="row-title">{task.title}</span>
            <span className="muted">
              {[
                t(
                  open ? (self ? 'workspace.self' : 'workspace.unassigned') : (filters[task.state] ?? 'workspace.open'),
                ),
                task.priority !== 'normal' ? t(priorities[task.priority]) : '',
              ]
                .filter(Boolean)
                .join(t('catalog.separator'))}
              {task.dueAt && !compact && (
                <>
                  {t('catalog.separator')}
                  <time dateTime={task.dueAt}>{formatTime(new Date(task.dueAt), format, h?.timeZone ?? 'UTC')}</time>
                </>
              )}
            </span>
          </span>
        </button>
        {open && self && (
          <button
            type="button"
            className="complete-button"
            disabled={blocked}
            aria-label={t('tasks.completeNamed', {title: task.title})}
            onClick={() => later(task, 'taskComplete')}
          >
            <Icon name="check" />
          </button>
        )}
        {!open && (
          <button
            type="button"
            className="secondary"
            disabled={blocked}
            onClick={() => {
              void change('taskReopen', {taskId: task.taskId, version: task.version});
            }}
          >
            {t('workspace.reopen')}
          </button>
        )}
      </SwipeRow>
    );
  }
  return (
    <div className="workspace" data-view={view}>
      <AppBar
        householdId={householdId}
        name={h?.name ?? t('workspace.loading')}
        language={language}
        view={view}
        unread={!!notices?.unread || !!data?.hasUnreadTaskInbox}
        paused={h?.status === 'paused'}
        avatar={avatar}
        points={subPoints(authority.data, format)}
        icon={h?.icon}
        iconColor={h?.iconColor}
        onGo={go}
      />
      {sub && (
        <div className="sub-bar">
          <button type="button" className="icon-button" aria-label={t('nav.back')} onClick={back}>
            <Icon name="back" />
          </button>
          <h1>{segment ? viewLabel(segment[0]!) : t(labels[view])}</h1>
        </div>
      )}
      {segment && (
        <div className="segmented" role="tablist" aria-label={viewLabel(segment[0]!)}>
          {segment.map(v => (
            <button
              type="button"
              role="tab"
              key={v}
              aria-selected={view === v}
              onClick={() => navigate('/households/' + householdId + '?view=' + v, true)}
            >
              {t(labels[v])}
            </button>
          ))}
        </div>
      )}
      <SafetyProvider householdId={householdId} session={session} language={language} compact={view !== 'safety'}>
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
        {loading && <Skeleton count={4} label={t('workspace.loading')} />}
        {!loading && !data && (
          <button type="button" onClick={() => setRefresh(v => v + 1)}>
            {t('common.refresh')}
          </button>
        )}
        {h && view === 'home' && (
          <section className="plain today">
            <TodayHeader name={session.account.displayName} language={language} format={format} timeZone={h.timeZone} />
            {h.status === 'paused' && (
              <p className="notice" role="status">
                {t('consent.householdPaused')}
              </p>
            )}
            {h.canEdit && authority.data && (
              <GettingStarted
                householdId={householdId}
                language={language}
                invited={h.memberCount > 1}
                linked={(authority.data.links ?? []).some(l => l.state === 'active')}
                onInvite={() => go('members')}
                onLink={() => go('authority')}
                onTask={() => navigate('/households/' + householdId + '?view=participantTasks&give=any')}
              />
            )}
            <PlanNotice
              householdId={householdId}
              language={language}
              format={format}
              timeZone={h.timeZone}
              onOpen={() => go('settings')}
            />
            {data?.hasUnreadTaskInbox && (
              <button type="button" className="row-button" onClick={() => go('notices')}>
                <span className="dot" aria-hidden="true" />
                <span className="grow">{t('workspace.unreadShared')}</span>
                <Icon name="chevron" />
              </button>
            )}
            <Attention
              householdId={householdId}
              session={session}
              language={language}
              format={format}
              timeZone={h.timeZone}
              data={exchange.data}
              authority={authority.data}
              reload={exchangeReload}
              onChanged={message => {
                setNotice(message);
                refreshAll();
              }}
              onReviews={() => go('reviews')}
            />
            <WeekGlance
              householdId={householdId}
              language={language}
              format={format}
              timeZone={h.timeZone}
              reload={exchangeReload + ':' + refresh + ':' + habitsReload}
              onOpen={() => go('calendar')}
            />
            {!!authority.data?.links?.some(link => link.role === 'dom' && link.state === 'active') && (
              <section>
                <h2>{t('authority.yourSubs')}</h2>
                {authority.data.links
                  .filter(link => link.role === 'dom' && link.state === 'active')
                  .map(link => {
                    const power = authority.data?.powers?.find(item => item.membershipId === link.subId),
                      name = link.subName;
                    return (
                      <div className="person-card" key={link.linkId}>
                        <strong>{name || t('partner.unnamed')}</strong>
                        {power && (
                          <>
                            <PointsStepper
                              power={power}
                              name={name}
                              householdId={householdId}
                              session={session}
                              language={language}
                              format={format}
                              onChanged={refreshAll}
                            />
                            <div className="workspace-actions">
                              <OutcomeActions
                                pointsOnly
                                power={power}
                                name={name}
                                householdId={householdId}
                                session={session}
                                language={language}
                                onChanged={message => {
                                  setNotice(message);
                                  refreshAll();
                                }}
                              />
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
              </section>
            )}
            <TodaySharedTasks
              householdId={householdId}
              csrfToken={session.csrfToken}
              language={language}
              reload={exchangeReload + refresh}
              format={format}
              timeZone={h.timeZone}
            />
            <div className="section-head">
              <h2>{t('workspace.todo')}</h2>
              <button type="button" className="link-button" onClick={() => go('tasks')}>
                {t('workspace.allTasks')}
              </button>
            </div>
            {today.length ? (
              <ul className="card-list timeline">{today.map(task => row(task, true))}</ul>
            ) : (
              <div className="empty-card">
                <p>{t('workspace.nothingDue')}</p>
                <button type="button" onClick={() => setAdding('task')}>
                  <Icon name="plus" />
                  {t('today.addTask')}
                </button>
              </div>
            )}
            {authority.data && (
              <TodayAssignedHabits
                habits={assignedHabits}
                me={authority.data.actorMembershipId}
                householdId={householdId}
                session={session}
                language={language}
                onChanged={() => setAuthorityReload(v => v + 1)}
              />
            )}
            <TodayHabits
              householdId={householdId}
              csrfToken={session.csrfToken}
              language={language}
              reload={habitsReload}
              onAdd={() => setAdding('habit')}
              onOpen={() => go('habits')}
            />
            <TodayCheckins
              householdId={householdId}
              csrfToken={session.csrfToken}
              language={language}
              reload={habitsReload}
              onSaved={() => setNotice('routines.confirmed')}
            />
            <div className="workspace-stats">
              {(['open', 'overdue', 'done'] as const).map(k => (
                <div key={k}>
                  <strong>{count(k)}</strong>
                  <span>
                    {t(({open: 'workspace.open', done: 'workspace.done', overdue: 'workspace.overdue'} as const)[k])}
                  </span>
                </div>
              ))}
            </div>
            <div className="tiles">
              <button type="button" onClick={() => go('checkins')}>
                <Icon name="routines" />
                {t('routines.checkinsTitle')}
              </button>
              <button type="button" onClick={() => go('rules')}>
                <Icon name="library" />
                {t('library.guidance')}
              </button>
              <button type="button" onClick={() => go('notes')}>
                <Icon name="library" />
                {t('library.notes')}
              </button>
              <button type="button" onClick={() => go('members')}>
                <Icon name="dynamic" />
                {t('workspace.invite')}
              </button>
            </div>
          </section>
        )}
        {view === 'exchange' && h && (
          <ExchangeView
            householdId={householdId}
            session={session}
            language={language}
            format={format}
            timeZone={h.timeZone}
            people={exchange.data?.people ?? []}
            onChanged={() => setExchangeReload(v => v + 1)}
          />
        )}
        {view === 'overview' && h && (
          <Overview
            householdId={householdId}
            session={session}
            language={language}
            format={format}
            timeZone={h.timeZone}
            data={exchange.data}
            authority={authority.data}
            habits={assignedHabits}
            progress={progress.data}
            onAssign={(person, task) =>
              navigate(
                '/households/' +
                  householdId +
                  '?view=participantTasks' +
                  (person ? '&give=' + person : '') +
                  (task ? '&task=' + task : ''),
              )
            }
            onChanged={message => {
              if (message !== 'authority.pointsSaved') setNotice(message);
              refreshAll();
            }}
          />
        )}
        {view === 'authority' && h && (
          <AuthorityView
            householdId={householdId}
            session={session}
            language={language}
            format={format}
            timeZone={h.timeZone}
            data={authority.data}
            onChanged={refreshAll}
          />
        )}
        {view === 'notices' && h && (
          <NoticesView
            householdId={householdId}
            session={session}
            language={language}
            format={format}
            timeZone={h.timeZone}
            data={notices}
            onOpen={target => go(target === 'home' ? 'home' : target)}
            onRead={() => {
              setNoticeReload(v => v + 1);
              setRefresh(v => v + 1);
            }}
          />
        )}
        {view === 'shop' && h && (
          <ShopView
            householdId={householdId}
            session={session}
            language={language}
            format={format}
            timeZone={h.timeZone}
            isDom={
              (authority.data?.powers ?? []).length > 0 || (authority.data?.links ?? []).some(l => l.role === 'dom')
            }
            onChanged={refreshAll}
          />
        )}
        {view === 'templates' && h && (
          <TemplatesView
            householdId={householdId}
            session={session}
            language={language}
            timeZone={h.timeZone}
            subjects={(authority.data?.powers ?? [])
              .filter(p => p.tasks)
              .map(p => ({
                membershipId: p.membershipId,
                name: authority.data?.members?.find(m => m.membershipId === p.membershipId)?.name ?? '',
              }))}
          />
        )}
        {view === 'automations' && h && (
          <AutomationsView
            householdId={householdId}
            session={session}
            language={language}
            format={format}
            timeZone={h.timeZone}
          />
        )}
        {view === 'board' && h && (
          <BoardView progress={progress.data} failed={progress.failed} language={language} format={format} />
        )}
        {view === 'reviews' && h && (
          <ReviewsView householdId={householdId} session={session} language={language} format={format} />
        )}
        {view === 'dynamic' && h && (
          <section className="plain">
            <div className="dynamic-card">
              <HouseholdMark name={h.name} icon={h.icon} color={h.iconColor} size="large" />
              <span className="grow">
                <strong>{h.name}</strong>
                <span className="muted">
                  {t('workspace.memberCount')} {h.memberCount}
                </span>
              </span>
            </div>
            <ul className="menu">
              {menu
                .filter(
                  v =>
                    (v !== 'overview' || subjects) &&
                    (v !== 'board' || (authority.data?.links ?? []).some(l => l.state === 'active')),
                )
                .map(v => (
                  <li key={v}>
                    <button type="button" onClick={() => go(v)}>
                      <span className="grow">{viewLabel(v)}</span>
                      <Icon name="chevron" />
                    </button>
                  </li>
                ))}
            </ul>
          </section>
        )}
        {view === 'tasks' && data && (
          <section className="plain">
            <Hint label={t('hint.more')}>{t('workspace.privateTasks')}</Hint>
            <div className="chips">
              {Object.keys(filters).map(f => (
                <button
                  type="button"
                  key={f}
                  aria-pressed={filter === f}
                  onClick={() => {
                    setFilter(f);
                    setCursor(undefined);
                  }}
                >
                  {t(filters[f] ?? 'workspace.open')}
                </button>
              ))}
            </div>
            {!data.tasks?.length && !editor && (
              <div className="empty-card">
                <p>{t('workspace.emptyTitle')}</p>
                <button type="button" disabled={blocked} onClick={() => setAdding('task')}>
                  <Icon name="plus" />
                  {t('today.addTask')}
                </button>
              </div>
            )}
            <ul className="card-list">{data.tasks?.filter(visible).map(task => row(task, false))}</ul>
            {data.nextCursor && (
              <button type="button" disabled={busy} onClick={() => setCursor(data.nextCursor!)}>
                {t('portal.more')}
              </button>
            )}
            {cursor && (
              <button type="button" onClick={() => setCursor(undefined)}>
                {t('workspace.firstPage')}
              </button>
            )}
            {h && (
              <PersonalSeriesPanel
                base={base}
                csrfToken={session.csrfToken}
                language={language}
                format={format}
                timeZone={h.timeZone}
                refresh={refresh}
                blocked={blocked}
                onSave={(fields, schedule, series, hide, automation) =>
                  void change(
                    'personalSeriesSave',
                    {
                      ...safety,
                      fields,
                      schedule,
                      ...(series
                        ? {seriesId: series.seriesId, version: series.version}
                        : automation
                          ? {automation}
                          : {}),
                    },
                    undefined,
                    hide && !series
                      ? (_result, body) =>
                          markCalendar(householdId, session.csrfToken, 'taskSeries', String(body.operationId), true)
                      : undefined,
                  )
                }
                onStop={series =>
                  void change('personalSeriesStop', {seriesId: series.seriesId, version: series.version})
                }
              />
            )}
          </section>
        )}
        {view === 'calendar' && h && (
          <PlannerView
            householdId={householdId}
            csrfToken={session.csrfToken}
            language={language}
            format={format}
            timeZone={h.timeZone}
            reload={refresh + ':' + authorityReload}
            onOpen={go}
          />
        )}
        {view === 'participantTasks' && h && (
          <PartnerPanel
            householdId={householdId}
            session={session}
            language={language}
            format={format}
            timeZone={h.timeZone}
            pointsSettings={data?.pointsSettings}
            outcomeSubjects={(authority.data?.powers ?? []).filter(p => p.outcomes).map(p => p.membershipId)}
          />
        )}
        {view === 'rewards' && h && (
          <CatalogPanel householdId={householdId} session={session} language={language} format={format} />
        )}
        {view === 'checkins' && h && (
          <SharedCheckins householdId={householdId} csrfToken={session.csrfToken} language={language} />
        )}
        {(view === 'habits' || view === 'checkins') && h && (
          <RoutinesPanel
            key={view}
            householdId={householdId}
            session={session}
            language={language}
            format={format}
            timeZone={personalTimeZone}
            section={view}
          />
        )}
        {(view === 'rules' || view === 'notes') && h && (
          <LibraryPanel
            key={view}
            householdId={householdId}
            session={session}
            language={language}
            format={format}
            timeZone={h.timeZone}
            section={view === 'notes' ? 'notes' : 'guidance'}
          />
        )}
        {view === 'members' && h && (
          <>
            <InvitationManager
              householdId={householdId}
              session={session}
              language={language}
              format={format}
              timeZone={h.timeZone}
            />
            <MemberAdministration
              householdId={householdId}
              session={session}
              language={language}
              format={format}
              timeZone={h.timeZone}
            />
          </>
        )}
        {view === 'relationships' && h && (
          <Relationships
            householdId={householdId}
            session={session}
            language={language}
            format={format}
            timeZone={h.timeZone}
          />
        )}
        {view === 'settings' && h && (
          <section>
            <PlanPanel
              householdId={householdId}
              csrfToken={session.csrfToken}
              language={language}
              format={format}
              timeZone={h.timeZone}
            />
            {h.canEdit ? (
              <SettingsForm
                household={h}
                draft={settings}
                blocked={blocked}
                language={language}
                onDraft={setSettings}
                onSave={current =>
                  void change('settingsUpdate', {
                    ...current,
                    name: current.name.trim(),
                    timeZone: current.timeZone.trim(),
                  })
                }
              />
            ) : (
              <p>{t('workspace.settingsDenied')}</p>
            )}
            {h.canEdit && data?.pointsSettings && (
              <form
                onSubmit={event => {
                  event.preventDefault();
                  if (pointsDraft)
                    void change('pointsConfigure', {
                      version: pointsDraft.version,
                      pointsSettings: {enabled: pointsDraft.enabled, label: pointsDraft.label?.trim() || null},
                    });
                }}
              >
                <h3>{t('workspace.pointsSettings')}</h3>
                <Hint label={t('hint.more')}>{t('workspace.pointsSettingsHelp')}</Hint>
                <label>
                  <input
                    type="checkbox"
                    disabled={blocked}
                    checked={(pointsDraft ?? data.pointsSettings).enabled}
                    onChange={event =>
                      setPointsDraft({
                        ...(pointsDraft ?? data.pointsSettings!),
                        version: pointsDraft?.version ?? h.version,
                        enabled: event.target.checked,
                      })
                    }
                  />
                  {t('workspace.pointsEnabled')}
                </label>
                <label>
                  {t('workspace.pointsLabel')}
                  <input
                    maxLength={32}
                    disabled={blocked}
                    value={(pointsDraft ?? data.pointsSettings).label ?? ''}
                    onChange={event =>
                      setPointsDraft({
                        ...(pointsDraft ?? data.pointsSettings!),
                        version: pointsDraft?.version ?? h.version,
                        label: event.target.value,
                      })
                    }
                  />
                </label>
                <button type="submit" disabled={blocked || !pointsDraft}>
                  {t('workspace.saveSettings')}
                </button>
              </form>
            )}
            <IntegrationsPanel
              householdId={householdId}
              csrfToken={session.csrfToken}
              language={language}
              blocked={blocked}
            />
            <TermsForm
              householdId={householdId}
              session={session}
              language={language}
              terms={terms}
              onSaved={() => setTermsReload(v => v + 1)}
            />
            <button type="button" className="danger" onClick={onLeave}>
              {t('onboarding.leave')}
            </button>
            {children}
          </section>
        )}
      </SafetyProvider>
      {editor && (
        <Layer
          title={t(editor.taskId ? 'workspace.taskDetails' : 'workspace.addPrivateTask')}
          backLabel={t('nav.back')}
          onClose={() => setEditor(undefined)}
          status={
            <>
              {error && <PlanAlert error={error} householdId={householdId} language={language} />}
              {notice && <p role="status">{t(notice)}</p>}
            </>
          }
        >
          <TaskEditor
            householdId={householdId}
            csrfToken={session.csrfToken}
            key={editor.taskId ?? 'new'}
            isNew={!editor.taskId}
            fields={editor.fields}
            language={language}
            disabled={blocked}
            onCancel={() => setEditor(undefined)}
            onSave={(fields, hide, automation) => {
              void change(
                editor.taskId ? 'taskUpdate' : 'taskCreate',
                {
                  ...safety,
                  fields,
                  ...(editor.taskId
                    ? {taskId: editor.taskId, version: editor.version}
                    : automation
                      ? {automation}
                      : {}),
                },
                undefined,
                hide && !editor.taskId
                  ? result => markCalendar(householdId, session.csrfToken, 'task', String(result.taskId), true)
                  : undefined,
              );
            }}
            onArchive={
              editor.taskId
                ? () => {
                    const taskId = editor.taskId!,
                      version = editor.version!;
                    setEditor(undefined);
                    pendingKind.current = 'taskArchive';
                    schedule({
                      id: taskId,
                      message: t('tasks.archived'),
                      run: () => {
                        void change('taskArchive', {taskId, version});
                      },
                    });
                  }
                : undefined
            }
          />
        </Layer>
      )}
      {pending && <UndoToast message={pending.message} undoLabel={t('tasks.undo')} onUndo={undo} />}
      <BottomNav
        current={tab}
        label={tabLabel}
        language={language}
        unreadTasks={!!data?.hasUnreadTaskInbox}
        onGo={go}
        onAdd={() => setAdding('menu')}
      />
      {adding && (
        <Sheet
          title={t(
            adding === 'menu'
              ? 'workspace.add'
              : adding === 'task'
                ? 'workspace.addPrivateTask'
                : adding === 'habit'
                  ? 'quick.newHabit'
                  : 'quick.newNote',
          )}
          closeLabel={t('onboarding.cancel')}
          onClose={() => setAdding(undefined)}
        >
          {adding === 'menu' ? (
            <ul className="menu">
              {additions.map(item => (
                <li key={item.label}>
                  <button
                    type="button"
                    onClick={() => {
                      if (item.quick) {
                        setAdding(item.quick);
                        return;
                      }
                      setAdding(undefined);
                      if (item.query) navigate('/households/' + householdId + '?view=' + item.view + item.query);
                      else go(item.view);
                    }}
                  >
                    <span className="grow">{t(item.label)}</span>
                    <Icon name="chevron" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            h && (
              <QuickAdd
                key={adding}
                kind={adding}
                householdId={householdId}
                csrfToken={session.csrfToken}
                language={language}
                timeZone={personalTimeZone}
                safety={safety}
                onDone={message => {
                  setAdding(undefined);
                  setError(undefined);
                  setNotice(message);
                  setRefresh(v => v + 1);
                  setHabitsReload(v => v + 1);
                }}
                onMore={() => {
                  const target = adding === 'task' ? 'tasks' : adding === 'habit' ? 'habits' : 'notes';
                  setAdding(undefined);
                  if (target === 'tasks') pendingEditor.current = {fields: blank()};
                  if (view === target) {
                    setEditor(pendingEditor.current);
                    pendingEditor.current = undefined;
                  } else go(target);
                }}
              />
            )
          )}
        </Sheet>
      )}
    </div>
  );
}
function TaskEditor({
  householdId,
  csrfToken,
  fields,
  language,
  disabled,
  onCancel,
  onSave,
  onArchive,
  isNew = false,
}: {
  householdId: string;
  csrfToken: string;
  fields: TaskFields;
  language: string;
  disabled: boolean;
  onCancel: () => void;
  onSave: (fields: TaskFields, hide: boolean, automation: AttachedAutomationConfig | null) => void;
  onArchive?: () => void;
  isNew?: boolean;
}) {
  const t = createTranslator(language),
    [value, setValue] = useState(fields),
    [hide, setHide] = useState(false),
    [automation, setAutomation] = useState<AttachedAutomationConfig | null>(null),
    [step, setStep] = useState(0);
  const dateInput = (date: string | null) => {
    if (!date) return '';
    const d = new Date(date),
      local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 16);
  };
  const maxDue = useHorizonDateTime(dateInput(fields.dueAt));
  return (
    <form
      className="task-editor"
      onSubmit={e => {
        e.preventDefault();
        if (isNew && step < 2) {
          setStep(step + 1);
          return;
        }
        onSave({...value, title: value.title.trim(), description: value.description.trim()}, hide, automation);
      }}
    >
      {isNew && <p className="muted">{t('guided.stepProgress', {current: step + 1, total: 3})}</p>}
      {(!isNew || step === 0) && (
        <>
          <h3>{t(isNew ? 'guided.taskWhat' : 'workspace.taskDetails')}</h3>
          <label>
            {t('workspace.taskTitle')}
            <input
              required
              maxLength={120}
              disabled={disabled}
              value={value.title}
              onChange={e => setValue(v => ({...v, title: e.target.value}))}
            />
          </label>
          <label>
            {t('workspace.description')}
            <textarea
              maxLength={1000}
              disabled={disabled}
              value={value.description}
              onChange={e => setValue(v => ({...v, description: e.target.value}))}
            />
          </label>
        </>
      )}
      {(!isNew || step === 1) && (
        <>
          <h3>{t('guided.taskDetails')}</h3>
          <label>
            {t('workspace.assignment')}
            <select
              disabled={disabled}
              value={value.assignment}
              onChange={e => setValue(v => ({...v, assignment: e.target.value as TaskFields['assignment']}))}
            >
              <option value="unassigned">{t('workspace.unassigned')}</option>
              <option value="self">{t('workspace.self')}</option>
            </select>
          </label>
          <label>
            {t('workspace.dueAt')}
            <input
              type="datetime-local"
              max={maxDue}
              disabled={disabled}
              value={dateInput(value.dueAt)}
              onChange={e => {
                const date = e.target.value ? new Date(e.target.value) : null;
                if (!date || Number.isFinite(date.getTime()))
                  setValue(v => ({...v, dueAt: date?.toISOString() ?? null}));
              }}
            />
          </label>
          <details>
            <summary>{t('guided.moreOptions')}</summary>
            <label>
              {t('workspace.priority')}
              <select
                disabled={disabled}
                value={value.priority}
                onChange={e => setValue(v => ({...v, priority: e.target.value as TaskFields['priority']}))}
              >
                {Object.keys(priorities).map(p => (
                  <option key={p} value={p}>
                    {t(priorities[p as TaskFields['priority']])}
                  </option>
                ))}
              </select>
            </label>
          </details>
        </>
      )}
      {(!isNew || step === 2) && (
        <>
          <h3>{isNew ? t('guided.review') : t('workspace.taskDetails')}</h3>
          {isNew && (
            <p>
              {t('guided.taskReview', {
                title: value.title || t('guided.untitled'),
                assignment: t(value.assignment === 'self' ? 'workspace.self' : 'workspace.unassigned'),
                due: value.dueAt ? t('guided.hasDueDate') : t('guided.noDueDate'),
              })}
            </p>
          )}
          {isNew && <CalendarPrivacyField language={language} checked={hide} disabled={disabled} onChange={setHide} />}
          {isNew && (
            <AttachedAutomationEditor
              householdId={householdId}
              csrfToken={csrfToken}
              language={language}
              disabled={disabled}
              value={automation}
              onChange={setAutomation}
              triggers={['ownTaskDone']}
              actions={['notice', 'webhook']}
            />
          )}
        </>
      )}
      {isNew && step > 0 && (
        <button type="button" disabled={disabled} onClick={() => setStep(step - 1)}>
          {t('guided.back')}
        </button>
      )}
      {isNew && step < 2 ? (
        <button type="submit" disabled={disabled || (step === 0 && !value.title.trim())}>
          {t('guided.continue')}
        </button>
      ) : (
        <button type="submit" disabled={disabled}>
          {t('workspace.saveTask')}
        </button>
      )}
      <button type="button" disabled={disabled} onClick={onCancel}>
        {t('onboarding.cancel')}
      </button>
      {!isNew && onArchive && (
        <button type="button" className="danger" disabled={disabled} onClick={onArchive}>
          {t('workspace.archive')}
        </button>
      )}
    </form>
  );
}
