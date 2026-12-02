import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deliverWebhooks, endpointFingerprint, type WebhookEndpoint} from '../apps/instance/webhook-delivery.js';

// A stand-in for the database: hands out queued deliveries and records finishes.
function fakePool(endpoint: WebhookEndpoint, count: number) {
  let left = count;
  const finished: string[] = [];
  let claimsInFlight = 0,
    maxClaimsInFlight = 0;
  const pool = {
    finished,
    get maxClaimsInFlight() {
      return maxClaimsInFlight;
    },
    async query(sql: string, args: unknown[]) {
      if (sql.includes('webhook_sync')) return {rows: []};
      if (sql.includes('webhook_claim')) {
        claimsInFlight++;
        maxClaimsInFlight = Math.max(maxClaimsInFlight, claimsInFlight);
        await new Promise(r => setTimeout(r, 5));
        claimsInFlight--;
        if (left <= 0) return {rows: [{delivery: null}]};
        left--;
        return {
          rows: [
            {
              delivery: {
                id: 'd' + left,
                destinationId: endpoint.id,
                fingerprint: endpointFingerprint(endpoint),
                payload: {n: left},
              },
            },
          ],
        };
      }
      if (sql.includes('webhook_finish')) {
        finished.push(String(args[1]));
        return {rows: []};
      }
      throw Error('unexpected ' + sql);
    },
  };
  return pool;
}
async function withEndpoint(run: (endpoint: WebhookEndpoint, file: string) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), 'hooks-'));
  const endpoint = {
    id: '11111111-1111-4111-8111-111111111111',
    householdId: '22222222-2222-4222-8222-222222222222',
    ownerId: '33333333-3333-4333-8333-333333333333',
    name: 'Fixture',
    url: 'https://hooks.example.com/x',
    secret: 'ab'.repeat(32),
  };
  const file = join(folder, 'webhooks.json');
  await writeFile(file, JSON.stringify({endpoints: [endpoint]}), {mode: 0o600});
  try {
    await run(endpoint, file);
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
}
const slow = (ms: number) => async () => {
  await new Promise(r => setTimeout(r, ms));
  return 204;
};

test('slow endpoints are sent in parallel lanes while claims stay one at a time', async () =>
  withEndpoint(async (endpoint, file) => {
    const pool = fakePool(endpoint, 8),
      started = Date.now();
    const sent = await deliverWebhooks(pool as never, {instanceId: 'i', webhooksFile: file}, slow(200), {
      concurrency: 4,
    });
    assert.equal(sent, 8);
    assert.equal(pool.finished.length, 8);
    assert.ok(Date.now() - started < 8 * 200, 'faster than sending one by one');
    assert.equal(pool.maxClaimsInFlight, 1, 'claims never overlap');
  }));
test('a pass stops claiming when its time budget is spent', async () =>
  withEndpoint(async (endpoint, file) => {
    const pool = fakePool(endpoint, 50);
    const sent = await deliverWebhooks(pool as never, {instanceId: 'i', webhooksFile: file}, slow(150), {
      concurrency: 2,
      budgetMs: 100,
    });
    assert.ok(sent <= 4, 'at most one more round per lane after the budget');
  }));
test('a pass is bounded in count', async () =>
  withEndpoint(async (endpoint, file) => {
    const pool = fakePool(endpoint, 50);
    assert.equal(
      await deliverWebhooks(pool as never, {instanceId: 'i', webhooksFile: file}, slow(1), {
        concurrency: 3,
        maxDeliveries: 7,
      }),
      7,
    );
  }));
