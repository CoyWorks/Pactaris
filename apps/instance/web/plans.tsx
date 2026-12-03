import React, {useEffect, useState} from 'react';
import {WholeNumber} from './whole-number.js';
import {Link} from './navigation.js';
import {createTranslator, formatTime, type MessageKey} from '../../../packages/i18n/index.js';

// Household plans (docs/HOUSEHOLD_PLANS.md). Every member sees the level, until when, its monthly price,
// how it is paid (subscription with its holder, or prepaid) and who added how many months. Only the price of
// the current level is shown; the owner sees a new level's price in a quote before changing to it.
type Tier = 'free' | 'level1' | 'level2';
type PaidTier = Exclude<Tier, 'free'>;
type Price = {amount: number; currency: string};
export type PlanView = {
  tier: Tier;
  paidUntil: string | null;
  kind: 'free' | 'prepaid' | 'subscription';
  subscription: {holderName: string | null; state: 'active' | 'paused'; tier: PaidTier; mine: boolean} | null;
  price: Price | null;
  canChangeLevel: boolean;
  version: string;
  endingSoon: boolean;
  extraMembers: number;
  limits: Record<string, number>;
  history: {
    name: string | null;
    months: number;
    tier: PaidTier;
    source: 'prepaid' | 'subscription' | 'operator' | 'level';
    at: string;
  }[];
  paymentsAvailable: boolean;
  subscriptionId?: string | null;
  provider?: string | null;
  providerRef?: string | null;
  graceTier?: Tier | null;
  graceUntil?: string | null;
};
type Quote = {tier: PaidTier; price: Price | null; paidUntil: string | null; needsPayment: boolean; version: string};
const money = (p: Price, language: string) =>
  new Intl.NumberFormat(language, {style: 'currency', currency: p.currency}).format(p.amount / 100);
const tierLabel: Record<Tier, MessageKey> = {free: 'plan.free', level1: 'plan.level1', level2: 'plan.level2'};
const limitRows: [string, MessageKey][] = [
  ['members.active.max', 'plan.limitMembers'],
  ['oneoff.open.max', 'plan.limitOneOff'],
  ['series.active.max', 'plan.limitSeries'],
  ['habits.assigned.max', 'plan.limitHabits'],
  ['routines.active.max', 'plan.limitRoutines'],
  ['plan.horizon.days', 'plan.limitHorizon'],
  ['catalog.rewards.max', 'plan.limitRewards'],
  ['catalog.punishments.max', 'plan.limitPunishments'],
  ['shop.items.max', 'plan.limitShop'],
  ['automation.rules.max', 'plan.limitAutomation'],
];
type Usage = Record<string, {used: number; limit: number}>;

function Summary({
  plan,
  usage,
  language,
  format,
  timeZone,
}: {
  plan: PlanView;
  usage?: Usage;
  language: string;
  format: string;
  timeZone: string;
}) {
  const t = createTranslator(language);
  return (
    <>
      <p>
        <strong>{t(tierLabel[plan.tier])}</strong>
        {plan.paidUntil && (
          <span className="muted">
            {' '}
            {t('plan.until', {date: formatTime(new Date(plan.paidUntil), format, timeZone)})}
          </span>
        )}
      </p>
      {plan.price && <p>{t('plan.perMonth', {price: money(plan.price, language)})}</p>}
      {plan.endingSoon && plan.paidUntil && plan.tier !== 'free' && (
        <p className="notice" role="status">
          {t('plan.endingSoon', {
            tier: t(tierLabel[plan.tier]),
            date: formatTime(new Date(plan.paidUntil), format, timeZone),
          })}
        </p>
      )}
      {plan.kind === 'subscription' && plan.subscription && (
        <p className="muted">
          {t(plan.subscription.state === 'paused' ? 'plan.subscriptionPaused' : 'plan.subscriptionBy', {
            name: plan.subscription.holderName ?? t('plan.formerMember'),
          })}
        </p>
      )}
      {plan.kind === 'prepaid' && <p className="muted">{t('plan.prepaid')}</p>}
      <dl className="plan-limits">
        {limitRows
          .filter(([key]) => key in plan.limits)
          .map(([key, label]) => (
            <React.Fragment key={key}>
              <dt>{t(label)}</dt>
              <dd className={usage?.[key] && usage[key]!.used >= usage[key]!.limit ? 'over' : undefined}>
                {usage?.[key]
                  ? t('plan.usage', {used: String(usage[key]!.used), limit: String(usage[key]!.limit)})
                  : plan.limits[key]}
              </dd>
            </React.Fragment>
          ))}
      </dl>
      {usage && <p className="muted">{t('plan.usageHint')}</p>}
      {plan.extraMembers > 0 && <p className="muted">{t('plan.extraMembers', {count: String(plan.extraMembers)})}</p>}
    </>
  );
}

function History({
  plan,
  language,
  format,
  timeZone,
}: {
  plan: PlanView;
  language: string;
  format: string;
  timeZone: string;
}) {
  const t = createTranslator(language);
  if (!plan.history.length) return <p className="muted">{t('plan.historyEmpty')}</p>;
  return (
    <ul className="card-list">
      {plan.history.map((h, i) => (
        <li key={i} className="row">
          <span className="grow">
            <span>
              {h.source === 'level'
                ? t('plan.historyLevel', {name: h.name ?? t('plan.formerMember'), tier: t(tierLabel[h.tier])})
                : h.source === 'operator'
                  ? t('plan.historyOperator', {months: h.months, tier: t(tierLabel[h.tier])})
                  : h.source === 'subscription'
                    ? t('plan.historySubscription', {
                        name: h.name ?? t('plan.formerMember'),
                        months: h.months,
                        tier: t(tierLabel[h.tier]),
                      })
                    : t('plan.historyPrepaid', {
                        name: h.name ?? t('plan.formerMember'),
                        months: h.months,
                        tier: t(tierLabel[h.tier]),
                      })}
            </span>
            <span className="muted">{formatTime(new Date(h.at), format, timeZone)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Dynamic → Settings: the plan, adding months, the owner's level change and the list of who added time. */
export function PlanPanel({
  householdId,
  csrfToken,
  language,
  format,
  timeZone,
}: {
  householdId: string;
  csrfToken: string;
  language: string;
  format: string;
  timeZone: string;
}) {
  const t = createTranslator(language),
    [plan, setPlan] = useState<PlanView>(),
    [months, setMonths] = useState(1),
    [target, setTarget] = useState<PaidTier>('level1'),
    [quote, setQuote] = useState<Quote>(),
    [usage, setUsage] = useState<Usage>(),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState<MessageKey>();
  useEffect(() => {
    let live = true;
    void fetch('/api/households/' + householdId + '/plan/usage', {cache: 'no-store'})
      .then(r => (r.ok ? (r.json() as Promise<Usage>) : undefined))
      .then(v => {
        if (live && v) setUsage(v);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [householdId, plan?.version]);
  function load() {
    return fetch('/api/households/' + householdId + '/plan', {cache: 'no-store'}).then(r =>
      r.ok ? (r.json() as Promise<PlanView>) : undefined,
    );
  }
  function show(v: PlanView) {
    setPlan(v);
    setTarget(v.tier === 'level1' ? 'level2' : 'level1');
  }
  useEffect(() => {
    let live = true;
    void load()
      .then(v => {
        if (live && v) show(v);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [householdId]); // eslint-disable-line react-hooks/exhaustive-deps -- householdId and session stay fixed while mounted (the workspace is keyed by them); helpers recreated each render must not retrigger the load
  async function post(action: 'extend' | 'cancel' | 'quote' | 'level', body: unknown, done?: MessageKey) {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const r = await fetch('/api/households/' + householdId + '/plan/' + action, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken},
        body: JSON.stringify(body),
      });
      const data = (await r.json()) as PlanView & Quote & {messageKey?: string};
      if (r.ok) {
        if (action === 'quote') setQuote(data);
        else {
          show(data);
          setQuote(undefined);
          if (done) setMessage(done);
        }
        return;
      }
      const known: MessageKey[] = [
        'plan.paymentsUnavailable',
        'plan.notHolder',
        'plan.levelRequired',
        'plan.ownerOnly',
        'plan.quoteChanged',
      ];
      setMessage(known.includes(data.messageKey as MessageKey) ? (data.messageKey as MessageKey) : 'plan.failed');
      if (data.messageKey === 'plan.quoteChanged') {
        setQuote(undefined);
        const v = await load();
        if (v) show(v);
      }
    } catch {
      setMessage('plan.failed');
    } finally {
      setBusy(false);
    }
  }
  if (!plan) return null;
  const others = (['level1', 'level2'] as PaidTier[]).filter(x => x !== plan.tier);
  const alert =
    message === 'plan.failed' ||
    message === 'plan.notHolder' ||
    message === 'plan.ownerOnly' ||
    message === 'plan.quoteChanged';
  return (
    <section className="plan-panel">
      <h3>{t('plan.title')}</h3>
      <Summary plan={plan} usage={usage} language={language} format={format} timeZone={timeZone} />
      {plan.tier !== 'free' ? (
        <form
          className="plan-extend"
          onSubmit={e => {
            e.preventDefault();
            void post('extend', {months}, 'plan.extended');
          }}
        >
          <h4>{t('plan.extendTitle')}</h4>
          <p className="muted">{t('plan.extendHint', {tier: t(tierLabel[plan.tier])})}</p>
          <label>
            {t('plan.months')}
            <WholeNumber min={1} max={60} disabled={busy} value={months} onChange={setMonths} />
          </label>
          <button type="submit" disabled={busy}>
            {t('plan.extend')}
          </button>
          {!plan.paymentsAvailable && <p className="muted">{t('plan.paymentsSoon')}</p>}
        </form>
      ) : (
        !plan.canChangeLevel && <p className="muted">{t('plan.freeMember')}</p>
      )}
      {plan.canChangeLevel && (
        <div className="plan-change">
          <h4>{t('plan.changeTitle')}</h4>
          {quote ? (
            <div className="notice" role="region" aria-label={t('plan.quoteTitle', {tier: t(tierLabel[quote.tier])})}>
              <p>
                <strong>{t('plan.quoteTitle', {tier: t(tierLabel[quote.tier])})}</strong>
              </p>
              <p>
                {quote.price ? t('plan.quotePrice', {price: money(quote.price, language)}) : t('plan.quoteNoPrice')}
              </p>
              {quote.paidUntil && (
                <p className="muted">
                  {t('plan.quoteUntil', {date: formatTime(new Date(quote.paidUntil), format, timeZone)})}
                </p>
              )}
              {quote.needsPayment && (
                <p className="muted">
                  {t('plan.quotePayment')}
                  {!plan.paymentsAvailable && <> {t('plan.paymentsSoon')}</>}
                </p>
              )}
              <div className="calendar-actions">
                <button
                  type="button"
                  disabled={busy || (quote.needsPayment && !plan.paymentsAvailable)}
                  onClick={() => {
                    void post('level', {tier: quote.tier, version: quote.version}, 'plan.changed');
                  }}
                >
                  {t('plan.confirmChange')}
                </button>
                <button type="button" className="secondary" disabled={busy} onClick={() => setQuote(undefined)}>
                  {t('plan.keepLevel')}
                </button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={e => {
                e.preventDefault();
                void post('quote', {tier: target});
              }}
            >
              <p className="muted">{t('plan.changeHint')}</p>
              {others.length > 1 ? (
                <label>
                  {t('plan.level')}
                  <select value={target} disabled={busy} onChange={e => setTarget(e.target.value as PaidTier)}>
                    {others.map(x => (
                      <option key={x} value={x}>
                        {t(tierLabel[x])}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p>{t(tierLabel[others[0]!])}</p>
              )}
              <button type="submit" disabled={busy}>
                {t('plan.seePrice')}
              </button>
            </form>
          )}
        </div>
      )}
      <FrozenItems householdId={householdId} csrfToken={csrfToken} language={language} />
      {plan.subscription?.mine && (
        <button
          type="button"
          className="danger"
          disabled={busy}
          onClick={() => {
            void post('cancel', {}, 'plan.cancelled');
          }}
        >
          {t('plan.cancelSubscription')}
        </button>
      )}
      {message && <p role={alert ? 'alert' : 'status'}>{t(message)}</p>}
      <h4>{t('plan.historyTitle')}</h4>
      <History plan={plan} language={language} format={format} timeZone={timeZone} />
    </section>
  );
}

// Paused-by-the-plan labels in the normal lists. The list of frozen items is the same one Settings → Plan shows:
// only the person responsible for an item (the Dom for what they gave, the person for their own) sees it, so a
// label appears exactly where someone can act on it. One request per dynamic per half minute, shared by lists.
const frozenCache = new Map<string, {at: number; ids: Promise<Set<string>>}>();
function frozenIds(householdId: string) {
  const cached = frozenCache.get(householdId);
  if (cached && Date.now() - cached.at < 30000) return cached.ids;
  const ids = fetch('/api/households/' + householdId + '/plan/frozen', {cache: 'no-store'})
    .then(r => (r.ok ? (r.json() as Promise<FrozenGroup[]>) : []))
    .then(groups => new Set(groups.flatMap(g => g.items.filter(i => i.frozen).map(i => i.id))))
    .catch(() => new Set<string>());
  frozenCache.set(householdId, {at: Date.now(), ids});
  return ids;
}
/** The IDs of items in this dynamic that the plan has paused and that the viewer is responsible for. */
export function usePlanFrozen(householdId: string, reload?: unknown) {
  const [ids, setIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    void frozenIds(householdId).then(v => {
      if (live) setIds(v);
    });
    return () => {
      live = false;
    };
  }, [householdId, reload]);
  return ids;
}
/** A small label beside an item that the plan has paused. */
export function PlanPaused({language}: {language: string}) {
  return <span className="plan-paused">{createTranslator(language)('plan.pausedLabel')}</span>;
}
/** An error message; a plan limit or the plan horizon also links to Settings → Plan. */
export function PlanAlert({error, householdId, language}: {error: MessageKey; householdId: string; language: string}) {
  const t = createTranslator(language),
    plan = /\.(capacity|horizon)$/.test(error);
  return (
    <p role="alert">
      {t(error)}
      {plan && (
        <>
          {' '}
          <Link to={'/households/' + householdId + '?view=settings'}>{t('plan.openSettings')}</Link>
        </>
      )}
    </p>
  );
}

type FrozenGroup = {
  kind: 'series' | 'habit' | 'routine' | 'shop';
  personId: string | null;
  personName: string | null;
  limit: number;
  items: {id: string; title: string; frozen: boolean}[];
};
const kindLabel: Record<FrozenGroup['kind'], MessageKey> = {
  series: 'plan.kindSeries',
  habit: 'plan.kindHabit',
  routine: 'plan.kindRoutine',
  shop: 'plan.kindShop',
};
/** Items paused by the plan after a downgrade, and choosing which ones stay active. Only the person
 *  responsible sees a group: the Dom for Dom-given items, the person for their own. */
function FrozenItems({householdId, csrfToken, language}: {householdId: string; csrfToken: string; language: string}) {
  const t = createTranslator(language),
    [groups, setGroups] = useState<FrozenGroup[]>(),
    [choosing, setChoosing] = useState<string>(),
    [instead, setInstead] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState<MessageKey>();
  useEffect(() => {
    let live = true;
    void fetch('/api/households/' + householdId + '/plan/frozen', {cache: 'no-store'})
      .then(r => (r.ok ? (r.json() as Promise<FrozenGroup[]>) : undefined))
      .then(v => {
        if (live && v) setGroups(v);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [householdId]);
  async function swap(kind: FrozenGroup['kind'], activateId: string, freezeId: string) {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const r = await fetch('/api/households/' + householdId + '/plan/swap', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken},
        body: JSON.stringify({kind, activateId, freezeId}),
      });
      if (r.ok) {
        setGroups((await r.json()) as FrozenGroup[]);
        setChoosing(undefined);
        setMessage('plan.swapped');
      } else setMessage('plan.failed');
    } catch {
      setMessage('plan.failed');
    } finally {
      setBusy(false);
    }
  }
  if (!groups?.length) return message ? <p role="status">{t(message)}</p> : null;
  return (
    <div className="plan-frozen">
      <h4>{t('plan.frozenTitle')}</h4>
      <p className="muted">{t('plan.frozenHint')}</p>
      {groups.map(g => {
        const active = g.items.filter(i => !i.frozen);
        return (
          <section key={g.kind + ':' + (g.personId ?? '')} className="plain">
            <p>
              <strong>
                {g.personName
                  ? t('plan.frozenGroup', {kind: t(kindLabel[g.kind]), name: g.personName, limit: String(g.limit)})
                  : t('plan.frozenGroupDynamic', {kind: t(kindLabel[g.kind]), limit: String(g.limit)})}
              </strong>
            </p>
            <ul className="card-list plan-frozen-list">
              {g.items.map(i => (
                <li key={i.id}>
                  <div className="row">
                    <span className="grow">
                      {i.title}
                      {i.frozen && <span className="muted"> {t('plan.frozenItem')}</span>}
                    </span>
                    {i.frozen && active.length > 0 && choosing !== i.id && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => {
                          setChoosing(i.id);
                          setInstead(active[active.length - 1]!.id);
                        }}
                      >
                        {t('plan.activate')}
                      </button>
                    )}
                  </div>
                  {choosing === i.id && (
                    <form
                      className="plan-swap"
                      onSubmit={e => {
                        e.preventDefault();
                        void swap(g.kind, i.id, instead);
                      }}
                    >
                      <label>
                        {t('plan.activateInstead')}
                        <select value={instead} disabled={busy} onChange={e => setInstead(e.target.value)}>
                          {active.map(a => (
                            <option key={a.id} value={a.id}>
                              {a.title}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="calendar-actions">
                        <button type="submit" disabled={busy || !instead}>
                          {t('plan.activate')}
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => setChoosing(undefined)}
                        >
                          {t('plan.swapCancel')}
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {message && <p role={message === 'plan.failed' ? 'alert' : 'status'}>{t(message)}</p>}
    </div>
  );
}

/** Today: a short notice when the dynamic's plan ends within a week and does not renew. */
export function PlanNotice({
  householdId,
  language,
  format,
  timeZone,
  onOpen,
}: {
  householdId: string;
  language: string;
  format: string;
  timeZone: string;
  onOpen: () => void;
}) {
  const t = createTranslator(language),
    [plan, setPlan] = useState<PlanView>();
  useEffect(() => {
    let live = true;
    void fetch('/api/households/' + householdId + '/plan?brief=1', {cache: 'no-store'})
      .then(r => (r.ok ? (r.json() as Promise<PlanView>) : undefined))
      .then(v => {
        if (live) setPlan(v);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [householdId]);
  if (!plan?.endingSoon || !plan.paidUntil || plan.tier === 'free') return null;
  return (
    <button type="button" className="row-button" onClick={onOpen}>
      <span className="dot" aria-hidden="true" />
      <span className="grow">
        {t('plan.endingSoon', {
          tier: t(tierLabel[plan.tier]),
          date: formatTime(new Date(plan.paidUntil), format, timeZone),
        })}
      </span>
    </button>
  );
}

/** Operator console: one dynamic's plan, granting months, extra member places and subscription control. */
export function OperatorPlan({
  householdId,
  csrf,
  language,
  format,
  timeZone,
  onChanged,
}: {
  householdId: string;
  csrf: string;
  language: string;
  format: string;
  timeZone: string;
  onChanged?: () => void;
}) {
  const t = createTranslator(language),
    [plan, setPlan] = useState<PlanView>(),
    [tier, setTier] = useState<PaidTier>('level1'),
    [months, setMonths] = useState(1),
    [extra, setExtra] = useState(0),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState<MessageKey>();
  useEffect(() => {
    let live = true;
    void fetch('/api/operator/households/' + householdId + '/plan', {cache: 'no-store'})
      .then(r => (r.ok ? (r.json() as Promise<PlanView>) : undefined))
      .then(v => {
        if (live && v) {
          setPlan(v);
          setExtra(v.extraMembers);
        }
      })
      .catch(() => {
        if (live) setMessage('plan.failed');
      });
    return () => {
      live = false;
    };
  }, [householdId]);
  async function change(body: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const r = await fetch('/api/operator/households/' + householdId + '/plan', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-CSRF-Token': csrf},
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        setMessage(r.status === 409 ? 'plan.conflict' : 'plan.failed');
        return;
      }
      setPlan((await r.json()) as PlanView);
      setMessage('plan.saved');
      onChanged?.();
    } catch {
      setMessage('plan.failed');
    } finally {
      setBusy(false);
    }
  }
  if (!plan) return message ? <p role="alert">{t(message)}</p> : null;
  return (
    <section className="plan-panel">
      <Summary plan={plan} language={language} format={format} timeZone={timeZone} />
      {plan.graceTier && plan.graceUntil && (
        <p className="notice">
          {t('plan.operatorGrace', {
            tier: t(tierLabel[plan.graceTier]),
            date: formatTime(new Date(plan.graceUntil), format, timeZone),
          })}
        </p>
      )}
      {plan.subscription && (
        <div className="notice">
          <p>
            {t('plan.operatorSubscription', {
              state: t(plan.subscription.state === 'paused' ? 'plan.statePaused' : 'plan.stateActive'),
              provider: plan.provider ?? '—',
            })}
          </p>
          <div className="calendar-actions">
            {plan.subscription.state === 'active' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void change({action: 'pause'});
                }}
              >
                {t('plan.pause')}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void change({action: 'resume'});
                }}
              >
                {t('plan.resume')}
              </button>
            )}
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => {
                void change({action: 'stop'});
              }}
            >
              {t('plan.stop')}
            </button>
          </div>
        </div>
      )}
      <form
        onSubmit={e => {
          e.preventDefault();
          void change({action: 'grant', tier, months});
        }}
      >
        <h4>{t('plan.grantTitle')}</h4>
        <label>
          {t('plan.level')}
          <select value={tier} disabled={busy} onChange={e => setTier(e.target.value as PaidTier)}>
            <option value="level1">{t('plan.level1')}</option>
            <option value="level2">{t('plan.level2')}</option>
          </select>
        </label>
        <label>
          {t('plan.months')}
          <WholeNumber min={1} max={60} disabled={busy} value={months} onChange={setMonths} />
        </label>
        <button type="submit" disabled={busy}>
          {t('plan.grant')}
        </button>
      </form>
      <form
        onSubmit={e => {
          e.preventDefault();
          void change({action: 'members', extra});
        }}
      >
        <h4>{t('plan.extraTitle')}</h4>
        <label>
          {t('plan.extraLabel')}
          <WholeNumber min={0} max={984} disabled={busy} value={extra} onChange={setExtra} />
        </label>
        <button type="submit" disabled={busy}>
          {t('plan.saveExtra')}
        </button>
      </form>
      {message && <p role={message === 'plan.saved' ? 'status' : 'alert'}>{t(message)}</p>}
      <h4>{t('plan.historyTitle')}</h4>
      <History plan={plan} language={language} format={format} timeZone={timeZone} />
    </section>
  );
}
