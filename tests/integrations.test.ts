import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHmac} from 'node:crypto';
import {validIntegrationConfig, type IntegrationConfig} from '../packages/auth/integrations.js';
import {workspaceInput} from '../packages/auth/workspace.js';
import {integrationRequest, type IntegrationEvent} from '../apps/instance/integration-providers.js';
import {
  sealIntegration,
  openIntegration,
  integrationContext,
  integrationMetadata,
} from '../apps/instance/integration-config.js';
const id = '11111111-1111-4111-8111-111111111111',
  secret = 'ab'.repeat(32);
const payload: IntegrationEvent = {
  schemaVersion: 1,
  id,
  type: 'taskDone',
  occurredAt: '2026-11-30T18:00:00Z',
  automation: {name: 'Fixture', reference: 'CRM-1842', message: 'Next step'},
  source: {
    subject: {displayName: 'Example'},
    resource: {title: '@everyone Useful task', description: 'Detailed instructions', dueAt: '2026-12-01T18:00:00Z'},
  },
};
const configs: IntegrationConfig[] = [
  {
    includeDescription: true,
    settings: {type: 'json', url: 'https://hooks.example.com/a', secret, bearerToken: 'fixture'},
  },
  {
    includeDescription: true,
    settings: {type: 'discord', url: 'https://discord.com/api/webhooks/123456789012345678/' + 'a'.repeat(64)},
  },
  {
    includeDescription: true,
    settings: {type: 'telegram', botToken: '123456789:' + 'a'.repeat(35), chatId: '-100123456789', threadId: '12'},
  },
  {
    includeDescription: true,
    settings: {
      type: 'signal',
      url: 'https://signal.example.com/v2/send',
      number: '+441234567890',
      recipient: '+449876543210',
      bearerToken: 'fixture',
    },
  },
];
test('built-in destination validation prevents proxy URLs, malformed credentials and forged owner fields', () => {
  for (const config of configs) {
    assert.equal(validIntegrationConfig(config), true);
    assert.ok(
      workspaceInput('webhookSave', {
        operationId: id,
        destinationId: null,
        version: null,
        name: 'Workflow',
        type: config.settings.type,
        relationshipId: null,
        config,
      }),
    );
  }
  assert.equal(
    validIntegrationConfig({
      ...configs[1],
      settings: {type: 'discord', url: 'https://attacker.example/api/webhooks/123456/' + secret},
    }),
    false,
  );
  assert.equal(
    validIntegrationConfig({...configs[2], settings: {type: 'telegram', botToken: 'bad', chatId: '1', threadId: ''}}),
    false,
  );
  assert.throws(() =>
    workspaceInput('webhookSave', {
      operationId: id,
      destinationId: null,
      version: null,
      name: 'Workflow',
      type: 'json',
      relationshipId: null,
      config: configs[0],
      ownerId: id,
    }),
  );
  assert.ok(
    workspaceInput('webhookSave', {
      operationId: id,
      destinationId: id,
      version: '1',
      name: 'Rename',
      type: 'json',
      relationshipId: null,
      config: null,
    }),
  );
  assert.throws(() =>
    integrationMetadata(
      {...configs[0]!, settings: {type: 'json', url: 'https://127.0.0.1/a', secret, bearerToken: ''}},
      'Fixture',
      null,
    ),
  );
});
test('Discord, Telegram, Signal and JSON produce native requests while retaining references and bounding messages', () => {
  const discord = integrationRequest(configs[1]!, payload, id, '1'),
    d = JSON.parse(discord.body);
  assert.equal(new URL(discord.url).searchParams.get('wait'), 'true');
  assert.deepEqual(d.allowed_mentions, {parse: []});
  assert.match(d.content, /CRM-1842/);
  assert.ok(d.content.length <= 2000);
  const telegram = integrationRequest(configs[2]!, payload, id, '1'),
    t = JSON.parse(telegram.body);
  assert.equal(new URL(telegram.url).hostname, 'api.telegram.org');
  assert.equal(t.chat_id, '-100123456789');
  assert.equal(t.message_thread_id, 12);
  assert.equal(t.parse_mode, undefined);
  assert.equal(t.link_preview_options.is_disabled, true);
  const signal = integrationRequest(configs[3]!, payload, id, '1'),
    s = JSON.parse(signal.body);
  assert.deepEqual(s.recipients, ['+449876543210']);
  assert.match(s.message, /Detailed instructions/);
  assert.equal(signal.headers.Authorization, 'Bearer fixture');
  const json = integrationRequest({...configs[0]!, includeDescription: false}, payload, id, '123');
  assert.equal(JSON.parse(json.body).source.resource.description, '');
  assert.equal(
    json.headers['X-Pactaris-Signature'],
    'v1=' +
      createHmac('sha256', Buffer.from(secret, 'hex'))
        .update('123.' + id + '.' + json.body)
        .digest('hex'),
  );
  assert.equal(JSON.parse(json.body).automation.reference, 'CRM-1842');
  const long = integrationRequest(
    configs[1]!,
    {...payload, source: {...payload.source, resource: {title: '😀'.repeat(3000)}}},
    id,
    '1',
  );
  assert.ok(JSON.parse(long.body).content.length <= 2000);
});
test('connection settings are encrypted and cannot be moved between people, tenants or destinations', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'integration-key-'));
  try {
    const keyFile = join(folder, 'key');
    await writeFile(keyFile, secret, {mode: 0o600});
    const config = {storage: {root: folder, keyFile}},
      context = integrationContext(id, id, id),
      sealed = sealIntegration(config, context, configs[2]!);
    assert.ok(!sealed.includes('123456789'));
    assert.deepEqual(openIntegration(config, context, sealed), configs[2]);
    assert.throws(() => openIntegration(config, context + 'other', sealed));
    assert.throws(() => openIntegration(config, context, sealed.slice(0, -3) + 'bad'));
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
});
