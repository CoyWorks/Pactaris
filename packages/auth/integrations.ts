import {uuid} from './delegation.js';
export const integrationTypes = ['json', 'discord', 'telegram', 'signal'] as const;
export type IntegrationType = (typeof integrationTypes)[number];
export type IntegrationSettings =
  | {type: 'json'; url: string; secret: string; bearerToken: string}
  | {type: 'discord'; url: string}
  | {type: 'telegram'; botToken: string; chatId: string; threadId: string}
  | {type: 'signal'; url: string; number: string; recipient: string; bearerToken: string};
export type IntegrationConfig = {settings: IntegrationSettings; includeDescription: boolean};
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const keys = (x: Record<string, unknown>, names: string) =>
  Object.keys(x).sort().join(',') === names.split(',').sort().join(',');
const text = (x: unknown, max: number) =>
  typeof x === 'string' && x === x.trim() && x.length <= max && !/[\u0000-\u001f\u007f]/.test(x);
const https = (x: unknown) => {
  if (!text(x, 2048)) return false;
  try {
    const u = new URL(x as string);
    return u.protocol === 'https:' && !u.username && !u.password && !u.hash && (!u.port || u.port === '443');
  } catch {
    return false;
  }
};
export function validIntegrationConfig(x: unknown): x is IntegrationConfig {
  if (
    !record(x) ||
    !keys(x, 'settings,includeDescription') ||
    typeof x.includeDescription !== 'boolean' ||
    !record(x.settings)
  )
    return false;
  const s = x.settings;
  switch (s.type) {
    case 'json':
      return (
        keys(s, 'type,url,secret,bearerToken') &&
        https(s.url) &&
        typeof s.secret === 'string' &&
        /^[a-f0-9]{64}$/i.test(s.secret) &&
        text(s.bearerToken, 512)
      );
    case 'discord': {
      if (!keys(s, 'type,url') || !https(s.url)) return false;
      const u = new URL(s.url as string);
      return (
        u.hostname === 'discord.com' &&
        /^\/api(?:\/v\d+)?\/webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,200}$/.test(u.pathname) &&
        [...u.searchParams.keys()].every(k => k === 'thread_id') &&
        (!u.searchParams.has('thread_id') || /^\d{5,25}$/.test(u.searchParams.get('thread_id')!))
      );
    }
    case 'telegram':
      return (
        keys(s, 'type,botToken,chatId,threadId') &&
        typeof s.botToken === 'string' &&
        /^\d{5,20}:[A-Za-z0-9_-]{20,180}$/.test(s.botToken) &&
        typeof s.chatId === 'string' &&
        /^(?:-?[1-9]\d{0,19}|@[A-Za-z][A-Za-z0-9_]{4,63})$/.test(s.chatId) &&
        typeof s.threadId === 'string' &&
        /^(?:|[1-9]\d{0,14})$/.test(s.threadId)
      );
    case 'signal':
      return (
        keys(s, 'type,url,number,recipient,bearerToken') &&
        https(s.url) &&
        new URL(s.url as string).pathname.endsWith('/v2/send') &&
        !new URL(s.url as string).search &&
        typeof s.number === 'string' &&
        /^\+[1-9]\d{6,14}$/.test(s.number) &&
        typeof s.recipient === 'string' &&
        /^(?:\+[1-9]\d{6,14}|group\.[A-Za-z0-9+/_=-]{1,200})$/.test(s.recipient) &&
        text(s.bearerToken, 512)
      );
    default:
      return false;
  }
}
export function validIntegrationSave(v: Record<string, unknown>): boolean {
  return (
    (v.destinationId === null
      ? v.version === null
      : uuid(v.destinationId) && typeof v.version === 'string' && /^[1-9]\d{0,14}$/.test(v.version)) &&
    text(v.name, 80) &&
    !!v.name &&
    (v.relationshipId === null || uuid(v.relationshipId)) &&
    (integrationTypes as readonly unknown[]).includes(v.type) &&
    (v.config === null
      ? v.destinationId !== null
      : validIntegrationConfig(v.config) && v.config.settings.type === v.type)
  );
}
