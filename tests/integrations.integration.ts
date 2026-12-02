import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID, createHash} from 'node:crypto';
import pg from 'pg';
import {migrate} from '../packages/db/migrations.js';
import {sealIntegration, integrationContext, integrationMetadata} from '../apps/instance/integration-config.js';
import {deliverWebhooks} from '../apps/instance/webhook-delivery.js';
import {integrationRequest, type IntegrationEvent} from '../apps/instance/integration-providers.js';
import type {IntegrationConfig} from '../packages/auth/integrations.js';
const admin = process.env.TEST_DATABASE_URL;
test(
  'app destinations: encrypted settings, relationship isolation, idempotent tests, consent, worker and deletion',
  {skip: !admin, timeout: 60000},
  async () => {
    const folder = await mkdtemp(join(tmpdir(), 'integrations-fixture-')),
      root = new pg.Pool({connectionString: admin}),
      name = 'integrations_' + randomUUID().replaceAll('-', ''),
      owner = name + '_o',
      runtime = name + '_r',
      backup = name + '_b';
    let db: pg.Pool | undefined, worker: pg.Pool | undefined;
    const url = (role: string) => {
      const u = new URL(admin!);
      u.pathname = '/' + name;
      u.username = role;
      u.password = 'fixture';
      return u.href;
    };
    try {
      for (const [role, flags] of [
        [owner, 'NOBYPASSRLS'],
        [runtime, 'NOBYPASSRLS'],
        [backup, 'BYPASSRLS'],
      ])
        await root.query(`CREATE ROLE ${role} LOGIN PASSWORD 'fixture' NOSUPERUSER NOCREATEDB NOCREATEROLE ${flags}`);
      await root.query(`CREATE DATABASE ${name} OWNER ${owner}`);
      db = new pg.Pool({connectionString: url(owner)});
      worker = new pg.Pool({connectionString: url(runtime)});
      await migrate(db, process.cwd(), 'instance', runtime, backup);
      const q = async (sql: string, args: unknown[] = []) => (await db!.query(sql, args)).rows;
      await db.query(
        (await readFile('tests/fixtures/task_scheduler.sql', 'utf8')).split('-- Exercise earned points')[0]!,
      );
      const h = '10000000-0000-4000-8000-000000000001',
        instance = '10000000-0000-4000-8000-000000000002',
        actor = '10000000-0000-4000-8000-000000000003',
        sub = '20000000-0000-4000-8000-000000000001',
        subActor = '30000000-0000-4000-8000-000000000001',
        relationship = '40000000-0000-4000-8000-000000000001';
      const member = (await q('SELECT id FROM pactaris.memberships WHERE account_id=$1', [actor]))[0]!.id;
      await q("UPDATE pactaris.relationship_participants SET decision='accepted' WHERE household_id=$1", [h]);
      await q(
        "INSERT INTO pactaris.authority_links(household_id,id,dom_id,sub_id,state,label,is_primary) VALUES($1,$2,$3,$4,'active','Fixture',true)",
        [h, randomUUID(), member, sub],
      );
      await q('SELECT pactaris.authority_sync($1)', [h]);
      const keyFile = join(folder, 'key');
      await writeFile(keyFile, 'ab'.repeat(32), {mode: 0o600});
      const server = {instanceId: instance, storage: {root: folder, keyFile}};
      const destination = randomUUID(),
        config: IntegrationConfig = {
          includeDescription: true,
          settings: {type: 'discord', url: 'https://discord.com/api/webhooks/123456789012345678/' + 'a'.repeat(64)},
        };
      const save = {
          membershipId: member,
          operationId: destination,
          destinationId: null,
          version: null,
          name: 'Discord workflow',
          type: 'discord',
          relationshipId: relationship,
          config: {},
        },
        prepared = {
          ...integrationMetadata(config, save.name, relationship),
          sealedConfig: sealIntegration(server, integrationContext(h, member, destination), config),
        };
      const manage = async (
        action: string,
        body: Record<string, unknown>,
        data: unknown = {},
        who = actor,
        scope = instance,
      ) =>
        (
          await worker!.query('SELECT pactaris.webhook_manage($1,$2,$3,$4,$5,$6,$7) r', [
            h,
            scope,
            who,
            action,
            body,
            data,
            createHash('sha256').update(JSON.stringify(body)).digest('hex'),
          ])
        ).rows[0].r;
      let saved = await manage('webhookSave', save, prepared);
      assert.equal(saved.webhooks.destinations[0].kind, 'discord');
      assert.ok(!JSON.stringify(saved).includes('sealedConfig'));
      assert.ok(!JSON.stringify(saved).includes('a'.repeat(64)));
      assert.equal(
        (await q('SELECT sealed_config FROM pactaris.webhook_destinations WHERE id=$1', [destination]))[0]!
          .sealed_config,
        prepared.sealedConfig,
      );
      await manage('webhookSave', save, prepared);
      assert.equal(
        (await q('SELECT version::text FROM pactaris.webhook_destinations WHERE id=$1', [destination]))[0]!.version,
        '1',
        'operation retry does not save twice',
      );
      await worker.query('SELECT pactaris.webhook_sync($1,$2)', [instance, '[]']);
      assert.equal(
        (await q('SELECT enabled FROM pactaris.webhook_destinations WHERE id=$1', [destination]))[0]!.enabled,
        true,
        'legacy file synchronization preserves app destinations',
      );
      await assert.rejects(
        () =>
          manage(
            'webhookState',
            {membershipId: sub, operationId: randomUUID(), destinationId: destination, version: '1', state: 'disabled'},
            {},
            subActor,
          ),
        /workspace.denied/,
      );
      await assert.rejects(
        () =>
          manage(
            'webhookSave',
            {...save, operationId: randomUUID(), destinationId: destination, version: '99'},
            prepared,
          ),
        /workspace.conflict/,
      );
      await assert.rejects(
        () =>
          manage(
            'webhookSave',
            {...save, operationId: randomUUID(), destinationId: destination, version: '1'},
            prepared,
            actor,
            randomUUID(),
          ),
        /workspace.denied/,
      );
      const operation = randomUUID(),
        testBody = {membershipId: member, operationId: operation, destinationId: destination, version: '1'},
        payload: IntegrationEvent = {
          schemaVersion: 1,
          id: operation,
          type: 'test',
          occurredAt: new Date().toISOString(),
          automation: {name: 'Synthetic', reference: '', message: ''},
          source: {subject: {displayName: 'Example'}, resource: {title: 'Synthetic test'}},
        };
      await manage('webhookTest', testBody, {testPayload: payload});
      await manage('webhookTest', testBody, {testPayload: payload});
      assert.equal((await q('SELECT count(*)::int n FROM pactaris.webhook_deliveries'))[0]!.n, 1);
      const sent: {url: string; body: string}[] = [];
      await deliverWebhooks(worker, server, async (endpoint, id, body) => {
        assert.ok(endpoint.integration);
        const request = integrationRequest(endpoint.integration!, JSON.parse(body), id, '1');
        sent.push(request);
        return 200;
      });
      assert.equal(sent.length, 1);
      assert.match(sent[0]!.url, /discord.com/);
      assert.match(sent[0]!.body, /Synthetic test/);
      // No sharing approvals (owner decision, 2 December 2026): the Dom's own destination works right away.
      await worker.query('SELECT pactaris.automation_save($1,$2,$3,$4)', [
        h,
        instance,
        actor,
        {
          membershipId: member,
          operationId: randomUUID(),
          ruleId: null,
          version: null,
          fields: {
            name: 'Scoped workflow',
            subjectId: sub,
            trigger: 'taskDone',
            resourceId: null,
            threshold: 1,
            windowDays: 1,
            action: 'webhook',
            points: null,
            title: null,
            description: '',
            dailyLimit: 3,
            webhookId: destination,
            webhookReference: 'REF-1',
          },
        },
      ]);
      const task = randomUUID(),
        pair = (
          await q('SELECT * FROM pactaris.authority_pairs WHERE household_id=$1 AND holder_id=$2 AND subject_id=$3', [
            h,
            member,
            sub,
          ])
        )[0]!;
      await q(
        "INSERT INTO pactaris.partner_tasks(household_id,id,creator_id,assignee_id,agreement_id,agreement_version,fields,state) VALUES($1,$2,$3,$4,$5,1,$6,'assigned')",
        [
          h,
          task,
          member,
          sub,
          pair.agreement_id,
          {title: 'Real workflow task', description: 'Agreed instructions', priority: 'normal', dueAt: null},
        ],
      );
      await q("UPDATE pactaris.partner_tasks SET state='done',version=version+1 WHERE id=$1", [task]);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      await deliverWebhooks(worker, server, async (endpoint, id, body) => {
        sent.push(integrationRequest(endpoint.integration!, JSON.parse(body), id, '1'));
        return 200;
      });
      assert.equal(sent.length, 2);
      assert.match(sent[1]!.body, /REF-1/);
      assert.match(sent[1]!.body, /Real workflow task/);
      // A private/personal destination cannot be attached to another member's automation.
      const personal = randomUUID();
      await manage(
        'webhookSave',
        {...save, operationId: personal, name: 'Personal', relationshipId: null},
        {...prepared, sealedConfig: sealIntegration(server, integrationContext(h, member, personal), config)},
      );
      await assert.rejects(
        () =>
          worker!.query('SELECT pactaris.automation_save($1,$2,$3,$4)', [
            h,
            instance,
            actor,
            {
              membershipId: member,
              operationId: randomUUID(),
              ruleId: null,
              version: null,
              fields: {
                name: 'Wrong scope',
                subjectId: sub,
                trigger: 'taskDone',
                resourceId: null,
                threshold: 1,
                windowDays: 1,
                action: 'webhook',
                points: null,
                title: null,
                description: '',
                dailyLimit: 3,
                webhookId: personal,
                webhookReference: '',
              },
            },
          ]),
        /workspace.denied/,
      );
      // Editing only the name retains the ciphertext.
      saved = await manage('webhookSave', {
        ...save,
        destinationId: destination,
        operationId: randomUUID(),
        version: '1',
        name: 'Renamed',
        config: null,
      });
      assert.equal(saved.webhooks.destinations.find((d: {id: string}) => d.id === destination).version, '2');
      assert.equal(
        (await q('SELECT count(*)::int n FROM pactaris.webhook_consents WHERE destination_id=$1', [destination]))[0]!.n,
        0,
      );
      const test2 = {...testBody, operationId: randomUUID(), version: '2'};
      await manage('webhookTest', test2, {testPayload: payload});
      await manage('webhookState', {...test2, operationId: randomUUID(), state: 'disabled'});
      assert.equal(
        (
          await q("SELECT count(*)::int n FROM pactaris.webhook_deliveries WHERE state='cancelled' AND payload IS NULL")
        )[0]!.n,
        1,
      );
      await manage('webhookState', {...test2, operationId: randomUUID(), version: '3', state: 'deleted'});
      const erased = (
        await q('SELECT sealed_config,archived FROM pactaris.webhook_destinations WHERE id=$1', [destination])
      )[0]!;
      assert.equal(erased.sealed_config, null);
      assert.equal(erased.archived, true);
      const exported = (
        await worker.query("SELECT pactaris.account_export_page($1,$2,'integrationDestinations',NULL,25) r", [
          instance,
          actor,
        ])
      ).rows[0].r;
      assert.equal(exported.records.length, 2);
      assert.ok(!JSON.stringify(exported).includes('sealed_config'));
      assert.ok(!JSON.stringify(exported).includes('a'.repeat(64)));
      await assert.rejects(() => worker!.query('SELECT * FROM pactaris.webhook_receipts'), /permission denied/);
      // Account deletion clears integration data itself, without relying on the membership status triggers.
      const kept = randomUUID();
      await manage(
        'webhookSave',
        {...save, operationId: kept},
        {
          ...prepared,
          sealedConfig: sealIntegration(server, integrationContext(h, member, kept), config),
        },
      );
      const queued = {membershipId: member, operationId: randomUUID(), destinationId: kept, version: '1'};
      await manage('webhookTest', queued, {testPayload: {...payload, id: queued.operationId}});
      assert.equal(
        (
          await q(
            "SELECT count(*)::int n FROM pactaris.webhook_deliveries WHERE destination_id=$1 AND state='pending'",
            [kept],
          )
        )[0]!.n,
        1,
      );
      await q('SELECT pactaris.account_erase_content($1,$2)', [h, actor]);
      assert.deepEqual(
        (
          await q(
            'SELECT enabled,archived,sealed_config IS NULL AS sealed_gone,recipient,name=id::text AS name_gone FROM pactaris.webhook_destinations WHERE id=$1',
            [kept],
          )
        )[0],
        {enabled: false, archived: true, sealed_gone: true, recipient: '', name_gone: true},
      );
      assert.deepEqual(
        await q('SELECT state,payload FROM pactaris.webhook_deliveries WHERE destination_id=$1', [kept]),
        [{state: 'cancelled', payload: null}],
      );
    } finally {
      await worker?.end();
      await db?.end();
      await root.query(`DROP DATABASE IF EXISTS ${name}`);
      for (const role of [owner, runtime, backup]) await root.query(`DROP ROLE IF EXISTS ${role}`);
      await root.end();
      await rm(folder, {recursive: true, force: true});
    }
  },
);
