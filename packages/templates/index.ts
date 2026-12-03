import {templatesEn} from './en.js';

/** One rule or protocol; applied as a private library draft. */
export type RuleItem = {kind: 'rule' | 'protocol'; title: string; body: string};
/** One count-based habit; applied as a personal draft or as a paused habit for a sub. */
export type HabitItem = {
  title: string;
  description: string;
  period: 'daily' | 'weekly';
  mode: 'minimum' | 'maximum';
  target: number;
};
/** One reward or punishment; applied to the person's own list, never in the shop. */
export type CatalogItem = {kind: 'reward' | 'consequence'; title: string; description: string; points: number};
type Base = {id: string; version: number; name: string; summary: string; guidance: string};
export type Template =
  | (Base & {kind: 'rules'; items: RuleItem[]})
  | (Base & {kind: 'habits'; items: HabitItem[]})
  | (Base & {kind: 'catalog'; items: CatalogItem[]});
export type TemplateKind = Template['kind'];

/** Curated templates per message language. Content is copied into the dynamic, so it is written per language. */
const byLanguage: Record<string, readonly Template[]> = {en: templatesEn};
export function templates(language: string): readonly Template[] {
  return byLanguage[language] ?? templatesEn;
}

/** Where a habit template goes: the person's own routines, or a sub they may set habits for. */
export type HabitTarget = {self: true} | {self: false; subjectId: string};
/** One command that creates one item. `module` is the gateway route it is sent to. */
export type TemplateRequest = {
  module: 'library' | 'routines' | 'authority';
  action: 'documentCreate' | 'routineCreate' | 'habitSave' | 'shopSave';
  body: Record<string, unknown>;
};

/**
 * The create command for one template item, in the exact shape the existing command accepts. Everything is
 * created private and switched off: library drafts, routine drafts, habits for a sub that the caller pauses
 * or starts as a separate explicit step, and rewards that are not in the shop.
 */
export function itemRequest(
  template: Template,
  index: number,
  operationId: string,
  context: {timeZone: string; target?: HabitTarget},
): TemplateRequest {
  const category = template.name.slice(0, 60);
  if (template.kind === 'rules') {
    const item = template.items[index]!;
    return {
      module: 'library',
      action: 'documentCreate',
      body: {
        operationId,
        kind: item.kind,
        fields: {
          title: item.title,
          body: item.body,
          category,
          position: index,
          visibility: 'private',
          recipients: [],
        },
      },
    };
  }
  if (template.kind === 'habits') {
    const item = template.items[index]!,
      target = context.target ?? {self: true};
    if (target.self)
      return {
        module: 'routines',
        action: 'routineCreate',
        body: {
          operationId,
          kind: 'habit',
          fields: {
            title: item.title,
            description: item.description,
            category,
            timeZone: context.timeZone,
            period: item.period,
            date: null,
            mode: item.mode,
            target: item.target,
            responseType: 'text',
          },
        },
      };
    return {
      module: 'authority',
      action: 'habitSave',
      body: {
        operationId,
        habitId: null,
        subjectId: target.subjectId,
        version: null,
        fields: {
          title: item.title,
          description: item.description,
          category,
          period: item.period,
          mode: item.mode,
          target: item.target,
          timeZone: context.timeZone,
          rewardPoints: null,
          penaltyPoints: null,
          punishment: null,
          milestoneEvery: null,
          milestonePoints: null,
        },
      },
    };
  }
  const item = template.items[index]!;
  return {
    module: 'authority',
    action: 'shopSave',
    body: {
      operationId,
      itemId: null,
      version: null,
      fields: {kind: item.kind, title: item.title, description: item.description, points: item.points},
      listed: false,
      autoGrant: false,
      weeklyLimit: null,
    },
  };
}
