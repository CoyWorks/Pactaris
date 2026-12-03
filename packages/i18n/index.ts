import {IntlMessageFormat} from 'intl-messageformat';
import messages from '../../locales/en/messages.json' with {type: 'json'};
import generated from './catalogs.generated.json' with {type: 'json'};
import manifest from '../../locales/manifest.json' with {type: 'json'};
export type MessageKey = keyof typeof messages;
const catalogs: Record<string, typeof messages> = generated;
const cache = new Map<string, IntlMessageFormat>();
type Parameters = {
  'domLimits.title': {name: string};
  'domLimits.readers': {names: string};
  'guided.assignedDue': {due: string};
  'guided.assignedReview': {title: string; person: string};
  'guided.destinationReview': {name: string; type: string; scope: string};
  'guided.stepProgress': {current: number; total: number};
  'guided.taskReview': {title: string; assignment: string; due: string};
  'guided.routineReviewName': {title: string};
  'guided.routineReviewWhen': {period: string; timezone: string};
  'guided.routineReviewDate': {date: string};
  'guided.routineReviewDays': {days: string};
  'guided.routineReviewGoal': {mode: string; target: number};
  'guided.routineReviewResponse': {response: string};
  'integration.messageReward': {points: number};
  'integration.messageReference': {reference: string};
  'integration.messageDue': {due: string};
  'integration.messageProgress': {total: number; goal: number};
  'automation.rewardNamed': {title: string};
  'automation.itemSuffix': {title: string};
  'automation.countSuffix': {count: number; days: number};
  'automation.punishmentNamed': {title: string};
  'automation.givePoints': {count: number};
  'automation.takePoints': {count: number};
  'automation.whenThen': {when: string; then: string};
  'automation.lastRun': {time: string; outcome: string};
  'automation.limit': {limit: number};
  'automation.byDom': {name: string};
  'automation.dailyLimitShown': {count: number};
  'automation.pointsSigned': {points: string};
  'automation.previewResult': {fired: number; events: number; days: number};
  'automation.stepProgress': {current: number; total: number};
  'automation.review.summary': {when: string; then: string};
  'automation.review.reference': {reference: string};
  'automation.review.message': {message: string};
  'automation.attachedSummary.always': {when: string; then: string};
  'automation.attachedSummary.less': {when: string; basis: string; count: number; then: string};
  'automation.attachedSummary.more': {when: string; basis: string; count: number; then: string};
  'automation.attachedSummary.eachFromStart': {when: string; basis: string; limit: number; then: string};
  'automation.attachedSummary.each': {when: string; basis: string; count: number; limit: number; then: string};
  'automation.conditionSummary.less': {basis: string; count: number};
  'automation.conditionSummary.more': {basis: string; count: number};
  'automation.conditionSummary.each': {basis: string; count: number; limit: number};
  'automation.conditionSummary.eachFromStart': {basis: string; limit: number};
  'authority.takeOne': {name: string};
  'authority.giveOne': {name: string};
  'authority.pendingGive': {count: string};
  'authority.pendingTake': {count: string};
  'plan.until': {date: string};
  'plan.perMonth': {price: string};
  'plan.usage': {used: string; limit: string};
  'sessions.minutes': {count: number};
  'sessions.until': {time: string};
  'sessions.sharedBy': {name: string};
  'sessions.atLocation': {location: string};
  'sessions.withNames': {names: string};
  'sessions.linkedNames': {names: string};
  'sessions.partOf': {name: string};
  'plan.frozenGroup': {kind: string; name: string; limit: string};
  'plan.frozenGroupDynamic': {kind: string; limit: string};
  'plan.endingSoon': {tier: string; date: string};
  'plan.extendHint': {tier: string};
  'plan.quoteTitle': {tier: string};
  'plan.quotePrice': {price: string};
  'plan.quoteUntil': {date: string};
  'plan.historyLevel': {name: string; tier: string};
  'plan.subscriptionBy': {name: string};
  'plan.subscriptionPaused': {name: string};
  'plan.extraMembers': {count: string};
  'plan.historyPrepaid': {name: string; months: number; tier: string};
  'plan.historySubscription': {name: string; months: number; tier: string};
  'plan.historyOperator': {months: number; tier: string};
  'plan.operatorSubscription': {state: string; provider: string};
  'plan.operatorGrace': {tier: string; date: string};
  'calendar.lastUsed': {time: string};
  'planner.todayLabel': {date: string};
  'planner.more': {count: string};
  'planner.itemCount': {count: string};
  'routines.trendMinimum': {count: string; target: string};
  'routines.trendMaximum': {count: string; target: string};
  'catalog.pointCredit': {count: string};
  'inbox.namedBalance': {label: string};
  'mail.invitation.body': {link: string};
  'partner.direction': {creator: string; assignee: string};
  'catalog.pointCost': {count: string};
  'errors.config': {field: string};
  'cli.preflight': {check: string};
  'today.progress': {count: string; target: string};
  'today.addOne': {title: string};
  'tasks.completeNamed': {title: string};
  'authority.pointsFor': {name: string};
  'authority.punishmentFor': {name: string};
  'authority.rankNumber': {rank: string};
  'authority.pointsBalance': {points: string};
  'habits.for': {name: string};
  'habits.progressMin': {count: string; target: string};
  'habits.progressMax': {count: string; target: string};
  'habits.streak': {count: string};
  'habits.streakBest': {count: string};
  'progress.change': {change: string};
  'authority.transferTitle': {sub: string; to: string};
  'authority.transferWaiting': {names: string};
  'shop.cost': {points: string};
  'shop.limitUsed': {used: string; limit: string};
  'shop.perWeek': {limit: string};
  'today.ringCount': {count: number; target: number};
  'today.goal': {mode: string; target: number; period: string};
  'today.greeting': {part: string};
  'today.greetingNamed': {part: string; name: string};
  'workspace.pointsBalance': {points: string};
  'templates.goal': {mode: string; target: number; period: string};
  'templates.points': {points: number};
  'templates.version': {version: number};
  'templates.add': {count: number};
  'templates.added': {count: number};
  'templates.undo': {count: number};
};
export function t<K extends MessageKey>(
  key: K,
  ...args: K extends keyof Parameters ? [Parameters[K]] : [Record<string, never>?]
): string {
  return translate(manifest.defaultLanguage, key, args[0] ?? {});
}
function translate(language: string, key: MessageKey, values: Record<string, string | number>): string {
  const selected = Object.hasOwn(catalogs, language) ? language : manifest.defaultLanguage;
  const catalog = catalogs[selected] ?? messages,
    cacheKey = selected + ':' + key;
  let message = cache.get(cacheKey);
  if (!message) {
    message = new IntlMessageFormat(catalog[key], selected);
    cache.set(cacheKey, message);
  }
  return String(message.format(values));
}
export function createTranslator(language = manifest.defaultLanguage): typeof t {
  return ((key: MessageKey, values: Record<string, string | number> = {}) =>
    translate(language, key, values)) as typeof t;
}
export function formatTime(value: Date, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeStyle: 'short', timeZone}).format(value);
}
