// Automation rules (#39, docs/AUTOMATION.md): "when this happens [N times within D days], then do that".
// Shared between the gateway, the private client and the app. The Instance re-checks everything when it runs.
import {validWebhookId, validWebhookReference} from './webhooks.js';
import {uuid} from './delegation.js';

export const automationTriggers = [
  'taskDone',
  'taskLate',
  'habitReached',
  'habitMissed',
  'breach',
  'ownTaskDone',
  'routineDone',
] as const;
export type AutomationTrigger = (typeof automationTriggers)[number];
/** Triggers about one's own private items: only for a personal rule. */
export const personalOnlyTriggers: readonly AutomationTrigger[] = ['ownTaskDone', 'routineDone'];
export const automationActions = ['pointsAdd', 'pointsTake', 'punishment', 'reward', 'notice', 'webhook'] as const;
export type AutomationAction = (typeof automationActions)[number];
export const automationOutcomes = [
  'applied',
  'paused',
  'noRight',
  'pointsOff',
  'blocked',
  'dailyLimit',
  'plan',
] as const;
export type AutomationOutcome = (typeof automationOutcomes)[number];
/** Which items a trigger can watch, as the list names them. */
export const triggerItems: Record<AutomationTrigger, readonly string[]> = {
  taskDone: ['series'],
  taskLate: ['series'],
  habitReached: ['habit'],
  habitMissed: ['habit'],
  breach: [],
  ownTaskDone: ['ownSeries'],
  routineDone: ['routine'],
};

export type AutomationFields = {
  name: string;
  subjectId: string;
  trigger: AutomationTrigger;
  resourceId: string | null;
  threshold: number;
  windowDays: number;
  action: AutomationAction;
  points: number | null;
  title: string | null;
  description: string;
  dailyLimit: number;
  catalogSelection?: AutomationCatalogReference;
  webhookId?: string;
  webhookReference?: string;
  condition?: ItemCondition;
};
export type AutomationCatalogReference = {itemId: string; version: string};
export function validAutomationCatalogReference(v: unknown): v is AutomationCatalogReference {
  return (
    record(v) &&
    Object.keys(v).sort().join(',') === 'itemId,version' &&
    uuid(v.itemId) &&
    typeof v.version === 'string' &&
    /^[1-9][0-9]{0,14}$/.test(v.version)
  );
}
export type ItemCondition = {
  operator: 'always' | '<' | '>' | '!';
  basis: 'total' | 'missing' | 'extra';
  count: number;
  limit: number;
};
export const defaultItemCondition: ItemCondition = {operator: 'always', basis: 'total', count: 0, limit: 1};
export function validItemCondition(v: unknown): v is ItemCondition {
  return (
    record(v) &&
    Object.keys(v).sort().join(',') === 'basis,count,limit,operator' &&
    ['always', '<', '>', '!'].includes(String(v.operator)) &&
    ['total', 'missing', 'extra'].includes(String(v.basis)) &&
    whole(v.count, 0, 1000) &&
    whole(v.limit, 1, 20)
  );
}
/** Number of effects for a closed period; SQL uses the same bounded calculation. */
export function itemConditionUnits(c: ItemCondition, total: number, goal: number): number {
  const n = c.basis === 'missing' ? Math.max(0, goal - total) : c.basis === 'extra' ? Math.max(0, total - goal) : total;
  return c.operator === 'always'
    ? 1
    : c.operator === '<'
      ? Number(n < c.count)
      : c.operator === '>'
        ? Number(n > c.count)
        : Math.min(c.limit, Math.max(0, n - c.count));
}
/** Item outcomes are authored as part of the item. The Instance derives each event and its scope. */
export type AttachedAutomationAction = {
  action: AutomationAction;
  points: number | null;
  title: string | null;
  description: string;
  catalogSelection?: AutomationCatalogReference;
  webhookId?: string;
  webhookReference?: string;
  condition?: ItemCondition;
};
export type AttachedAutomationConfig = {completed: AttachedAutomationAction[]; missed: AttachedAutomationAction[]};
export type AutomationRun = {outcome: AutomationOutcome; at: string; points: number | null};
export type AutomationRule = {
  ruleId: string;
  version: string;
  state: 'active' | 'paused' | 'archived';
  mine: boolean;
  ownerId: string;
  ownerName: string;
  subjectId: string;
  subjectName: string;
  planPaused: boolean;
  attachedTo: {kind: string; id: string} | null;
  fields: AutomationFields;
  resourceTitle: string | null;
  runs: AutomationRun[];
};
export type AutomationPerson = {
  id: string;
  name: string;
  self: boolean;
  items: {kind: string; id: string; title: string}[];
};
export type AutomationListing = {
  rules: AutomationRule[];
  people: AutomationPerson[];
  limit: number;
  pointsEnabled: boolean;
};
export type AutomationPreview = {events: number; fired: number; days: number};

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, min: number, max: number, multiline = false) =>
  typeof v === 'string' &&
  [...v].length >= min &&
  [...v].length <= max &&
  v === v.trim() &&
  !(
    multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u : /[\u0000-\u001f\u007f\uD800-\uDFFF]/u
  ).test(v);
const whole = (v: unknown, min: number, max: number) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

export function validAttachedAutomationConfig(v: unknown): v is AttachedAutomationConfig {
  if (
    !record(v) ||
    Object.keys(v).sort().join(',') !== 'completed,missed' ||
    !Array.isArray(v.completed) ||
    !Array.isArray(v.missed) ||
    v.completed.length > 10 ||
    v.missed.length > 10 ||
    v.completed.length + v.missed.length === 0
  )
    return false;
  const validAction = (x: unknown): x is AttachedAutomationAction => {
    if (
      !record(x) ||
      Object.keys(x)
        .filter(k => k !== 'condition' && k !== 'catalogSelection' && k !== 'webhookId' && k !== 'webhookReference')
        .sort()
        .join(',') !== 'action,description,points,title' ||
      ('condition' in x && !validItemCondition(x.condition)) ||
      !(automationActions as readonly unknown[]).includes(x.action) ||
      !text(x.description, 0, 500, true)
    )
      return false;
    if (x.action === 'reward' ? !validAutomationCatalogReference(x.catalogSelection) : 'catalogSelection' in x)
      return false;
    if (
      x.action === 'webhook'
        ? !validWebhookId(x.webhookId) || !validWebhookReference(x.webhookReference)
        : 'webhookId' in x || 'webhookReference' in x
    )
      return false;
    const points = x.action === 'pointsAdd' || x.action === 'pointsTake';
    if (points ? !whole(x.points, 1, 10000) : x.points !== null) return false;
    if (x.action === 'punishment' || x.action === 'reward' ? !text(x.title, 1, 120) : x.title !== null) return false;
    return x.action === 'punishment' || x.action === 'reward' || x.action === 'webhook' || x.description === '';
  };
  return v.completed.every(validAction) && v.missed.every(validAction);
}

/** A rule's fields, strictly. Personal rules (subject = writer) are checked on the Instance, which knows the writer. */
export function validAutomationFields(f: unknown): f is AutomationFields {
  if (
    !record(f) ||
    Object.keys(f)
      .filter(k => k !== 'condition' && k !== 'catalogSelection' && k !== 'webhookId' && k !== 'webhookReference')
      .sort()
      .join(',') !== 'action,dailyLimit,description,name,points,resourceId,subjectId,threshold,title,trigger,windowDays'
  )
    return false;
  if (
    f.action === 'webhook'
      ? !validWebhookId(f.webhookId) || !validWebhookReference(f.webhookReference)
      : 'webhookId' in f || 'webhookReference' in f
  )
    return false;
  if ('catalogSelection' in f && (f.action !== 'reward' || !validAutomationCatalogReference(f.catalogSelection)))
    return false;
  if ('condition' in f && !validItemCondition(f.condition)) return false;
  if (
    !text(f.name, 1, 80) ||
    !uuid(f.subjectId) ||
    !(automationTriggers as readonly unknown[]).includes(f.trigger) ||
    (f.resourceId !== null && !uuid(f.resourceId)) ||
    !whole(f.threshold, 1, 50) ||
    !whole(f.windowDays, 1, 30) ||
    !whole(f.dailyLimit, 1, 20) ||
    !(automationActions as readonly unknown[]).includes(f.action) ||
    !text(f.description, 0, 500, true)
  )
    return false;
  if (f.trigger === 'breach' && f.resourceId !== null) return false;
  const points = f.action === 'pointsAdd' || f.action === 'pointsTake';
  if (points ? !whole(f.points, 1, 10000) : f.points !== null) return false;
  if (f.action === 'punishment' || f.action === 'reward' ? !text(f.title, 1, 120) : f.title !== null) return false;
  if (f.action !== 'punishment' && f.action !== 'reward' && f.action !== 'webhook' && f.description !== '')
    return false;
  return true;
}

/** The Instance's answer, checked before it reaches the browser. */
export function automationListing(v: unknown): AutomationListing {
  const bad = () => {
    throw Error('routing.response');
  };
  if (
    !record(v) ||
    !Array.isArray(v.rules) ||
    v.rules.length > 1000 ||
    !Array.isArray(v.people) ||
    v.people.length > 200 ||
    !whole(v.limit, 0, 100000) ||
    typeof v.pointsEnabled !== 'boolean'
  )
    bad();
  const l = v as unknown as AutomationListing;
  const name = (x: unknown) => typeof x === 'string' && [...x].length <= 80;
  const rules = l.rules.map(r => {
    if (
      !record(r) ||
      !uuid(r.ruleId) ||
      typeof r.version !== 'string' ||
      !/^[1-9][0-9]{0,14}$/.test(r.version) ||
      !['active', 'paused', 'archived'].includes(r.state) ||
      typeof r.mine !== 'boolean' ||
      !uuid(r.ownerId) ||
      !name(r.ownerName) ||
      !uuid(r.subjectId) ||
      !name(r.subjectName) ||
      typeof r.planPaused !== 'boolean' ||
      !validAutomationFields(r.fields) ||
      (r.attachedTo !== null &&
        (!record(r.attachedTo) ||
          !['task', 'partnerTask', 'partnerSeries', 'personalSeries', 'habit', 'routine'].includes(
            String(r.attachedTo.kind),
          ) ||
          !uuid(r.attachedTo.id))) ||
      (r.resourceTitle !== null && (typeof r.resourceTitle !== 'string' || [...r.resourceTitle].length > 200)) ||
      !Array.isArray(r.runs) ||
      r.runs.length > 5
    )
      bad();
    const attachedTo = r.attachedTo === null ? null : (r.attachedTo as {kind: string; id: string});
    const runs = r.runs.map(u => {
      if (
        !record(u) ||
        !(automationOutcomes as readonly unknown[]).includes(u.outcome) ||
        typeof u.at !== 'string' ||
        !Number.isFinite(Date.parse(u.at)) ||
        (u.points !== null && !whole(u.points, -200000, 200000))
      )
        bad();
      return {outcome: u.outcome, at: u.at, points: u.points};
    });
    return {
      ruleId: r.ruleId,
      version: r.version,
      state: r.state,
      mine: r.mine,
      ownerId: r.ownerId,
      ownerName: r.ownerName,
      subjectId: r.subjectId,
      subjectName: r.subjectName,
      planPaused: r.planPaused,
      attachedTo,
      fields: r.fields,
      resourceTitle: r.resourceTitle,
      runs,
    };
  });
  const people = l.people.map(p => {
    if (
      !record(p) ||
      !uuid(p.id) ||
      !name(p.name) ||
      typeof p.self !== 'boolean' ||
      !Array.isArray(p.items) ||
      p.items.length > 60
    )
      bad();
    return {
      id: p.id,
      name: p.name,
      self: p.self,
      items: p.items.map(i => {
        if (
          !record(i) ||
          !['habit', 'series', 'ownSeries', 'routine'].includes(String(i.kind)) ||
          !uuid(i.id) ||
          typeof i.title !== 'string' ||
          [...i.title].length > 200
        )
          bad();
        return {kind: i.kind, id: i.id, title: i.title};
      }),
    };
  });
  return {rules, people, limit: l.limit, pointsEnabled: l.pointsEnabled};
}
export function automationPreview(v: unknown): AutomationPreview {
  if (!record(v) || !whole(v.events, 0, 1000000) || !whole(v.fired, 0, 1000000) || v.days !== 14)
    throw Error('routing.response');
  return {events: v.events as number, fired: v.fired as number, days: 14};
}
