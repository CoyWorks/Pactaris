// A Dom reads their sub's limits, read-only (owner decision, 2 December 2026; docs/CONSENT_SAFETY.md).
import {uuid} from './delegation.js';
import {activities, type Activity} from './consent.js';

export const limitFields = ['signal', 'hard', 'soft', 'aftercare', 'blockedActivities'] as const;
export type LimitField = (typeof limitFields)[number];
export type LimitsView =
  | {self: true; subjectId: string; hidden: LimitField[]; readers: {id: string; name: string}[]}
  | {
      self: false;
      subjectId: string;
      hidden: LimitField[];
      fields: Partial<{signal: string; hard: string; soft: string; aftercare: string; blockedActivities: Activity[]}>;
    };

export function validLimitsHidden(v: unknown): v is LimitField[] {
  return (
    Array.isArray(v) &&
    v.length <= limitFields.length &&
    new Set(v).size === v.length &&
    v.every(x => (limitFields as readonly unknown[]).includes(x))
  );
}
const text = (v: unknown, max: number) => typeof v === 'string' && [...v].length <= max;

/** The Instance's answer, checked before it reaches the browser. */
export function limitsView(v: unknown): LimitsView {
  const bad = (): never => {
    throw Error('routing.response');
  };
  if (!v || typeof v !== 'object') bad();
  const x = v as Record<string, unknown>;
  if (!uuid(x.subjectId) || !validLimitsHidden(x.hidden)) bad();
  const hidden = x.hidden as LimitField[],
    subjectId = x.subjectId as string;
  if (x.self === true) {
    if (!Array.isArray(x.readers) || x.readers.length > 200) bad();
    const readers = (x.readers as unknown[]).map(r => {
      const o = r as Record<string, unknown>;
      if (!o || !uuid(o.id) || !text(o.name, 80)) bad();
      return {id: o.id as string, name: o.name as string};
    });
    return {self: true, subjectId, hidden, readers};
  }
  if (x.self !== false || !x.fields || typeof x.fields !== 'object' || Array.isArray(x.fields)) bad();
  const f = x.fields as Record<string, unknown>,
    fields: Extract<LimitsView, {self: false}>['fields'] = {};
  for (const key of Object.keys(f)) {
    if (!(limitFields as readonly string[]).includes(key) || hidden.includes(key as LimitField)) bad();
    if (key === 'blockedActivities') {
      const list = f[key];
      if (!Array.isArray(list) || list.some(a => !(activities as readonly unknown[]).includes(a))) bad();
      fields.blockedActivities = list as Activity[];
    } else {
      if (!text(f[key], key === 'signal' ? 80 : 200)) bad();
      fields[key as 'signal' | 'hard' | 'soft' | 'aftercare'] = f[key] as string;
    }
  }
  return {self: false, subjectId, hidden, fields};
}
