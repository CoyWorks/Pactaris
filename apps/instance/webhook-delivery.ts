import {readFileSync, statSync} from 'node:fs';
import {createHash, createHmac, randomUUID} from 'node:crypto';
import {webhookUrl, sendWebhookRequest} from './webhook-http.js';
import {integrationRequest} from './integration-providers.js';
import {openIntegration, integrationContext} from './integration-config.js';
import type {IntegrationConfig} from '../../packages/auth/integrations.js';
import type pg from 'pg';
import type {InstanceConfig} from '../../packages/config/index.js';
import {uuid} from '../../packages/auth/delegation.js';
export type WebhookEndpoint = {
  id: string;
  householdId: string;
  ownerId: string;
  name: string;
  url: string;
  secret: string;
  integration?: IntegrationConfig;
};
export function endpointFingerprint(e: WebhookEndpoint): string {
  return createHash('sha256')
    .update(JSON.stringify([e.name, e.url, e.secret]))
    .digest('hex');
}
export function loadWebhookEndpoints(path?: string): WebhookEndpoint[] {
  if (!path) return [];
  const info = statSync(path);
  if (!info.isFile() || (info.mode & 0o077) !== 0) throw Error('webhook.config');
  const x = JSON.parse(readFileSync(path, 'utf8')) as {endpoints: WebhookEndpoint[]};
  if (!Array.isArray(x.endpoints) || x.endpoints.length > 100) throw Error('webhook.config');
  const seen = new Set<string>();
  for (const e of x.endpoints) {
    if (
      !uuid(e.id) ||
      !uuid(e.householdId) ||
      !uuid(e.ownerId) ||
      typeof e.name !== 'string' ||
      !e.name.trim() ||
      e.name.length > 80 ||
      typeof e.url !== 'string' ||
      typeof e.secret !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(e.secret) ||
      seen.has(e.id)
    )
      throw Error('webhook.config');
    webhookUrl(e.url);
    seen.add(e.id);
  }
  return x.endpoints;
}
export function webhookSignature(secret: string, id: string, timestamp: string, body: string): string {
  return (
    'v1=' +
    createHmac('sha256', Buffer.from(secret, 'hex'))
      .update(timestamp + '.' + id + '.' + body)
      .digest('hex')
  );
}
export {webhookUrl, publicIPv4} from './webhook-http.js';
export async function postWebhook(e: WebhookEndpoint, id: string, body: string): Promise<number> {
  const ts = String(Math.floor(Date.now() / 1000));
  if (e.integration) {
    const request = integrationRequest(e.integration, JSON.parse(body), id, ts);
    return sendWebhookRequest(request.url, request.headers, request.body, request.check);
  }
  return sendWebhookRequest(
    e.url,
    {
      'X-Pactaris-Delivery': id,
      'X-Pactaris-Timestamp': ts,
      'X-Pactaris-Signature': webhookSignature(e.secret, id, ts, body),
    },
    body,
  );
}
export async function syncWebhookEndpoints(
  db: Pick<pg.Pool, 'query'> | pg.PoolClient,
  config: Pick<InstanceConfig, 'instanceId' | 'webhooksFile'>,
): Promise<WebhookEndpoint[]> {
  const endpoints = loadWebhookEndpoints(config.webhooksFile);
  await db.query('SELECT pactaris.webhook_sync($1,$2)', [
    config.instanceId,
    JSON.stringify(
      endpoints.map(e => ({
        id: e.id,
        householdId: e.householdId,
        ownerId: e.ownerId,
        name: e.name,
        origin: new URL(e.url).origin,
        fingerprint: endpointFingerprint(e),
      })),
    ),
  ]);
  return endpoints;
}
type Claimed = {
  id: string;
  destinationId: string;
  fingerprint: string;
  payload: unknown;
  householdId?: string;
  ownerId?: string;
  sealedConfig?: string;
};

export type DeliveryOptions = {
  /** Deliveries sent at the same time. Default 4. */
  concurrency?: number;
  /** Stop claiming new deliveries after this many milliseconds. Default 20 000. */
  budgetMs?: number;
  /** Most deliveries per pass. Default 40. */
  maxDeliveries?: number;
};

/**
 * Lease + stable delivery IDs give at-least-once delivery; receivers deduplicate by ID.
 *
 * One pass claims and sends deliveries in a few parallel lanes until nothing is due, the time budget is
 * spent or the pass limit is reached. A slow or unreachable endpoint occupies one lane for at most one
 * request (5 s DNS + 5 s HTTP), so it cannot hold up the other lanes or, since the worker runs passes
 * on their own timer, the scheduler, reminders and automation (code review finding 3).
 */
export async function deliverWebhooks(
  pool: pg.Pool,
  config: Pick<InstanceConfig, 'instanceId' | 'webhooksFile' | 'storage'>,
  send = postWebhook,
  options: DeliveryOptions = {},
): Promise<number> {
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 16));
  const deadline = Date.now() + (options.budgetMs ?? 20_000);
  let remaining = options.maxDeliveries ?? 40;
  let delivered = 0;
  const endpoints = await syncWebhookEndpoints(pool, config);

  async function deliverOne(row: Claimed, lease: string): Promise<void> {
    let status: number | null = null;
    try {
      let endpoint = endpoints.find(e => e.id === row.destinationId && endpointFingerprint(e) === row.fingerprint);
      if (row.sealedConfig && row.householdId && row.ownerId) {
        const integration = openIntegration(
          config,
          integrationContext(row.householdId, row.ownerId, row.destinationId),
          row.sealedConfig,
        );
        const request = integrationRequest(
          integration,
          row.payload as Parameters<typeof integrationRequest>[1],
          row.id,
          '0',
        );
        endpoint = {
          id: row.destinationId,
          householdId: row.householdId,
          ownerId: row.ownerId,
          name: '',
          url: request.url,
          secret: '',
          integration,
        };
      }
      if (endpoint) status = await send(endpoint, row.id, JSON.stringify(row.payload));
    } catch {
      // Store only a generic failure, never URLs, keys or response bodies.
    }
    await pool.query('SELECT pactaris.webhook_finish($1,$2,$3,$4)', [config.instanceId, row.id, lease, status]);
    delivered++;
  }

  // Claims run one at a time: webhook_claim also prunes old rows, and those statements should not race
  // each other. Only the HTTP requests run in parallel.
  let claiming: Promise<unknown> = Promise.resolve();
  function claim(lease: string): Promise<Claimed | null> {
    const next = claiming.then(() =>
      pool.query('SELECT pactaris.webhook_claim($1,$2) AS delivery', [config.instanceId, lease]),
    );
    claiming = next.catch(() => undefined);
    return next.then(result => (result.rows[0]?.delivery ?? null) as Claimed | null);
  }

  async function lane(): Promise<void> {
    while (remaining > 0 && Date.now() < deadline) {
      remaining--;
      const lease = randomUUID();
      const row = await claim(lease);
      if (!row) return;
      await deliverOne(row, lease);
    }
  }

  await Promise.all(Array.from({length: concurrency}, () => lane()));
  return delivered;
}
