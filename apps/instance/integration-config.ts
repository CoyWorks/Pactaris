import {createCipheriv, createDecipheriv, createHash, createHmac, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {InstanceConfig} from '../../packages/config/index.js';
import {validIntegrationConfig, type IntegrationConfig} from '../../packages/auth/integrations.js';
import {webhookUrl} from './webhook-http.js';
/** Separate derived key and authenticated tenant/owner/destination context prevent ciphertext swapping. */
function key(config: Pick<InstanceConfig, 'storage'>): Buffer {
  if (!config.storage) throw Error('webhook.key');
  const raw = readFileSync(config.storage.keyFile, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/i.test(raw)) throw Error('webhook.key');
  return createHmac('sha256', Buffer.from(raw, 'hex')).update('pactaris.integrations.v1').digest();
}
export function sealIntegration(
  config: Pick<InstanceConfig, 'storage'>,
  context: string,
  value: IntegrationConfig,
): string {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(config), iv);
  cipher.setAAD(Buffer.from(context));
  return [
    'v1',
    iv.toString('base64url'),
    Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]).toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
  ].join('.');
}
export function openIntegration(
  config: Pick<InstanceConfig, 'storage'>,
  context: string,
  sealed: string,
): IntegrationConfig {
  const [version, iv, body, tag, ...extra] = sealed.split('.');
  if (version !== 'v1' || !iv || !body || !tag || extra.length) throw Error('webhook.cipher');
  const cipher = createDecipheriv('aes-256-gcm', key(config), Buffer.from(iv, 'base64url'));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(Buffer.from(tag, 'base64url'));
  const x: unknown = JSON.parse(
    Buffer.concat([cipher.update(Buffer.from(body, 'base64url')), cipher.final()]).toString(),
  );
  if (!validIntegrationConfig(x)) throw Error('webhook.cipher');
  return x;
}
export const integrationContext = (household: string, owner: string, id: string) =>
  JSON.stringify([household, owner, id]);
export function integrationMetadata(value: IntegrationConfig, name: string, relationshipId: unknown) {
  const s = value.settings,
    url = s.type === 'telegram' ? 'https://api.telegram.org/bot' + s.botToken + '/sendMessage' : s.url;
  webhookUrl(url);
  const recipient =
    s.type === 'telegram'
      ? s.chatId + (s.threadId ? '/' + s.threadId : '')
      : s.type === 'signal'
        ? s.recipient
        : s.type === 'discord'
          ? new URL(s.url).pathname.split('/').at(-2)!
          : new URL(url).origin;
  return {
    origin: new URL(url).origin,
    recipient,
    kind: s.type,
    fingerprint: createHash('sha256')
      .update(JSON.stringify([name, relationshipId, value]))
      .digest('hex'),
  };
}
