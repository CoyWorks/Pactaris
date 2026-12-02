import {createHmac} from 'node:crypto';
import {createTranslator} from '../../packages/i18n/index.js';
import type {IntegrationConfig} from '../../packages/auth/integrations.js';
export type IntegrationEvent = {
  schemaVersion: number;
  id: string;
  type: string;
  occurredAt: string;
  automation: {name: string; reference: string; message: string};
  source: {subject: {displayName: string}; resource: Record<string, unknown>};
};
const t = createTranslator('en');
const eventKeys = {
  taskDone: 'integration.event.taskDone',
  taskLate: 'integration.event.taskLate',
  ownTaskDone: 'integration.event.ownTaskDone',
  habitReached: 'integration.event.habitReached',
  habitMissed: 'integration.event.habitMissed',
  test: 'integration.event.test',
} as const;
const clip = (s: string, n: number) => {
  const cut = s.slice(0, n);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
};
export function integrationMessage(config: IntegrationConfig, payload: IntegrationEvent): string {
  const r = payload.source.resource,
    parts = [
      t(eventKeys[payload.type as keyof typeof eventKeys] ?? eventKeys.test),
      String(r.title ?? ''),
      payload.source.subject.displayName,
    ];
  if (payload.automation.reference)
    parts.push(t('integration.messageReference', {reference: payload.automation.reference}));
  if (typeof r.dueAt === 'string') parts.push(t('integration.messageDue', {due: r.dueAt}));
  const progress = r.progress as {total?: number} | undefined;
  if (progress && typeof progress.total === 'number' && typeof r.goal === 'number')
    parts.push(t('integration.messageProgress', {total: progress.total, goal: r.goal}));
  const reward = r.configuredReward as {points?: number} | undefined;
  if (reward && typeof reward.points === 'number') parts.push(t('integration.messageReward', {points: reward.points}));
  if (config.includeDescription && typeof r.description === 'string') parts.push(clip(r.description, 1000));
  if (payload.automation.message) parts.push(clip(payload.automation.message, 500));
  return clip(parts.filter(Boolean).join('\n'), 3500);
}
export function integrationRequest(
  config: IntegrationConfig,
  payload: IntegrationEvent,
  id: string,
  timestamp: string,
): {url: string; headers: Record<string, string>; body: string; check?: 'discord' | 'telegram'} {
  const s = config.settings,
    text = integrationMessage(config, payload);
  if (s.type === 'discord') {
    const u = new URL(s.url);
    u.searchParams.set('wait', 'true');
    return {
      url: u.href,
      headers: {},
      check: 'discord',
      body: JSON.stringify({content: clip(text, 1900), allowed_mentions: {parse: []}, flags: 4}),
    };
  }
  if (s.type === 'telegram')
    return {
      url: 'https://api.telegram.org/bot' + s.botToken + '/sendMessage',
      headers: {},
      check: 'telegram',
      body: JSON.stringify({
        chat_id: s.chatId,
        text,
        link_preview_options: {is_disabled: true},
        protect_content: true,
        ...(s.threadId ? {message_thread_id: Number(s.threadId)} : {}),
      }),
    };
  if (s.type === 'signal')
    return {
      url: s.url,
      headers: s.bearerToken ? {Authorization: 'Bearer ' + s.bearerToken} : {},
      body: JSON.stringify({number: s.number, recipients: [s.recipient], message: text}),
    };
  const output = config.includeDescription
      ? payload
      : {...payload, source: {...payload.source, resource: {...payload.source.resource, description: ''}}},
    body = JSON.stringify(output);
  return {
    url: s.url,
    headers: {
      'X-Pactaris-Delivery': id,
      'X-Pactaris-Timestamp': timestamp,
      'X-Pactaris-Signature':
        'v1=' +
        createHmac('sha256', Buffer.from(s.secret, 'hex'))
          .update(timestamp + '.' + id + '.' + body)
          .digest('hex'),
      ...(s.bearerToken ? {Authorization: 'Bearer ' + s.bearerToken} : {}),
    },
    body,
  };
}
