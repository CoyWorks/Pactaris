import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {endpointFingerprint, deliverWebhooks} from '../apps/instance/webhook-delivery.js';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {migrate} from '../packages/db/migrations.js';
const admin = process.env.TEST_DATABASE_URL;
test(
  'webhook snapshots without approvals, sensitive-data exclusion, leases, retries, private destinations and revocation',
  {skip: !admin, timeout: 60000},
  async () => {
    const folder = await mkdtemp(join(tmpdir(), 'webhook-fixture-'));
    const root = new pg.Pool({connectionString: admin}),
      name = 'hooks_' + randomUUID().replaceAll('-', ''),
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
        subActor = '30000000-0000-4000-8000-000000000001';
      const member = (await q('SELECT id FROM pactaris.memberships WHERE account_id=$1', [actor]))[0]!.id;
      await q("UPDATE pactaris.memberships SET display_name='Participant' WHERE household_id=$1", [h]);
      await q(
        "INSERT INTO pactaris.authority_links(household_id,id,dom_id,sub_id,state,label,is_primary) VALUES($1,$2,$3,$4,'active','Fixture',true)",
        [h, randomUUID(), member, sub],
      );
      await q('SELECT pactaris.authority_sync($1)', [h]);
      const endpoint = randomUUID(),
        rule = randomUUID(),
        destination = {
          id: endpoint,
          householdId: h,
          ownerId: member,
          name: 'Workflow fixture',
          url: 'https://hooks.example.com/secret-path',
          secret: 'ab'.repeat(32),
        },
        metadata = {
          id: endpoint,
          householdId: h,
          ownerId: member,
          name: 'Workflow fixture',
          origin: 'https://hooks.example.com',
          fingerprint: endpointFingerprint(destination),
        };
      await worker.query('SELECT pactaris.webhook_sync($1,$2)', [instance, JSON.stringify([metadata])]);
      const config = {
        name: 'External workflow',
        subjectId: sub,
        trigger: 'taskDone',
        resourceId: null,
        threshold: 1,
        windowDays: 1,
        action: 'webhook',
        points: null,
        title: null,
        description: 'Task notification',
        dailyLimit: 20,
        webhookId: endpoint,
        webhookReference: 'CRM-1842',
      };
      await worker.query('SELECT pactaris.automation_save($1,$2,$3,$4)', [
        h,
        instance,
        actor,
        {membershipId: member, operationId: rule, ruleId: null, version: null, fields: config},
      ]);
      const approve = async (who: string, mem: string) =>
        worker!.query('SELECT pactaris.webhook_command($1,$2,$3,$4,true)', [
          h,
          instance,
          who,
          {membershipId: mem, operationId: randomUUID(), destinationId: endpoint, allowed: true},
        ]);
      const finishTask = async () => {
        const id = randomUUID(),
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
            id,
            member,
            sub,
            pair.agreement_id,
            {
              title: 'Useful task',
              description: 'Detailed instructions',
              priority: 'high',
              dueAt: '2026-12-01T18:00:00Z',
              proofRequired: true,
              rewardPoints: 5,
              sharedReward: {title: 'Movie', description: 'An evening'},
            },
          ],
        );
        await q("UPDATE pactaris.partner_tasks SET state='done',version=version+1 WHERE id=$1", [id]);
        return id;
      };
      // Owner decision, 2 December 2026: a Dom's own notification about the sub's task needs no approval from the sub.
      await assert.rejects(() => approve(subActor, sub), /workspace.invalid/, 'there is no approval step any more');
      await finishTask();
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal(
        (await q('SELECT count(*)::int n FROM pactaris.webhook_deliveries'))[0]!.n,
        1,
        'sent without approvals',
      );
      await q('DELETE FROM pactaris.webhook_deliveries');
      const task = await finishTask();
      await q(
        "UPDATE pactaris.partner_tasks SET fields=jsonb_set(fields,'{description}','\"Changed afterwards\"') WHERE id=$1",
        [task],
      );
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      const claim = async (lease: string) =>
        (await worker!.query('SELECT pactaris.webhook_claim($1,$2) d', [instance, lease])).rows[0].d;
      const lease = randomUUID(),
        delivery = await claim(lease);
      assert.ok(delivery);
      assert.equal(delivery.payload.automation.reference, 'CRM-1842');
      assert.equal(delivery.payload.source.resource.id, task);
      assert.equal(delivery.payload.source.resource.description, 'Detailed instructions');
      assert.equal(delivery.payload.source.resource.proofRequired, true);
      assert.equal(delivery.payload.source.resource.configuredReward.points, 5);
      assert.equal(delivery.payload.source.subject.membershipId, sub);
      const serialized = JSON.stringify(delivery.payload);
      for (const word of [
        'proofId',
        'proofs',
        'photo',
        'video',
        'agreement',
        'limits',
        'blockedActivities',
        'playSession',
        'reflection',
        'accountId',
        'email',
      ])
        assert.ok(!serialized.includes(word), 'never sent: ' + word);
      assert.ok(!serialized.includes('accountId'));
      assert.ok(!serialized.includes('secret'));
      assert.equal(await claim(randomUUID()), null, 'active lease cannot be stolen');
      await worker.query('SELECT pactaris.webhook_finish($1,$2,$3,500)', [instance, delivery.id, lease]);
      await q("UPDATE pactaris.webhook_deliveries SET next_attempt=now()-interval '1 second' WHERE id=$1", [
        delivery.id,
      ]);
      const retryLease = randomUUID(),
        retry = await claim(retryLease);
      assert.equal(retry.id, delivery.id);
      assert.deepEqual(retry.payload, delivery.payload, 'retries preserve payload and ID');
      await worker.query('SELECT pactaris.webhook_finish($1,$2,$3,204)', [instance, retry.id, retryLease]);
      assert.equal(
        (await q('SELECT state FROM pactaris.webhook_deliveries WHERE id=$1', [retry.id]))[0]!.state,
        'delivered',
      );
      await finishTask();
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      const settings = join(folder, 'webhooks.json');
      await writeFile(settings, JSON.stringify({endpoints: [destination]}), {mode: 0o600});
      const sent: string[] = [];
      await deliverWebhooks(worker, {instanceId: instance, webhooksFile: settings}, async (_endpoint, _id, body) => {
        sent.push(body);
        return 204;
      });
      assert.equal(sent.length, 1);
      assert.equal(JSON.parse(sent[0]!).automation.reference, 'CRM-1842');
      const habit = randomUUID();
      await q(
        "INSERT INTO pactaris.authority_habits(household_id,id,holder_id,subject_id,title,description,period,mode,goal,time_zone,next_period) VALUES($1,$2,$3,$4,'Workflow habit','Detailed habit','daily','minimum',3,'UTC',current_date)",
        [h, habit, member, sub],
      );
      await worker.query('SELECT pactaris.automation_save($1,$2,$3,$4)', [
        h,
        instance,
        actor,
        {
          membershipId: member,
          operationId: randomUUID(),
          ruleId: null,
          version: null,
          fields: {...config, name: 'Habit workflow', trigger: 'habitReached', resourceId: habit},
        },
      ]);
      const emit = () =>
        q(
          "INSERT INTO pactaris.authority_habit_results(household_id,habit_id,period_start,total,result) VALUES($1,$2,current_date,4,'reached')",
          [h, habit],
        );
      await emit();
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      const habitDelivery = await claim(randomUUID());
      assert.equal(habitDelivery.payload.source.resource.kind, 'assignedHabit');
      assert.equal(habitDelivery.payload.source.resource.progress.total, 4);
      assert.equal(habitDelivery.payload.source.resource.goal, 3);
      await q("UPDATE pactaris.authority_habits SET state='paused' WHERE id=$1", [habit]);
      await q("UPDATE pactaris.authority_habits SET state='active' WHERE id=$1", [habit]);
      assert.equal(
        (await q('SELECT payload FROM pactaris.webhook_deliveries WHERE id=$1', [habitDelivery.id]))[0]!.payload,
        null,
        'pause clears a leased payload even after resume',
      );
      assert.equal(
        (await q('SELECT webhook_context FROM pactaris.automation_events WHERE resource_id=$1', [habit]))[0]!
          .webhook_context,
        null,
        'source pause cannot leave a replayable snapshot',
      );
      const next = await finishTask();
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      // The sub's own pause stops and clears what was queued about them.
      await q('UPDATE pactaris.memberships SET safety_paused=true WHERE household_id=$1 AND id=$2', [h, sub]);
      assert.equal(await claim(randomUUID()), null);
      await q('UPDATE pactaris.memberships SET safety_paused=false WHERE household_id=$1 AND id=$2', [h, sub]);
      assert.equal(
        (
          await q(
            "SELECT count(*)::int n FROM pactaris.webhook_deliveries WHERE state='cancelled' AND payload IS NULL AND rule_id=(SELECT id FROM pactaris.automation_rules WHERE name='External workflow')",
          )
        )[0]!.n,
        1,
      );
      const own = randomUUID();
      await q(
        "INSERT INTO pactaris.tasks(household_id,id,creator_membership_id,title,description,priority) VALUES($1,$2,$3,'Personal workflow','Own instructions','normal')",
        [h, own, member],
      );
      await worker.query('SELECT pactaris.automation_attach($1,$2,$3,$4)', [
        h,
        instance,
        actor,
        {
          membershipId: member,
          operationId: own,
          itemId: own,
          kind: 'task',
          automation: {
            completed: [
              {
                action: 'webhook',
                points: null,
                title: null,
                description: '',
                webhookId: endpoint,
                webhookReference: 'OWN-12',
              },
            ],
            missed: [],
          },
        },
      ]);
      await q("UPDATE pactaris.tasks SET state='done',version=version+1 WHERE id=$1", [own]);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      const ownDelivery = await claim(randomUUID());
      assert.equal(ownDelivery.payload.type, 'ownTaskDone');
      assert.equal(ownDelivery.payload.automation.reference, 'OWN-12');
      assert.equal(ownDelivery.payload.source.subject.membershipId, member);
      assert.equal(ownDelivery.payload.source.resource.description, 'Own instructions');
      await q("UPDATE pactaris.tasks SET state='archived' WHERE id=$1", [own]);
      assert.equal(
        (await q('SELECT state FROM pactaris.webhook_deliveries WHERE id=$1', [ownDelivery.id]))[0]!.state,
        'cancelled',
      );
      // A destination change cancels what was queued; no data is redirected to the new address.
      await finishTask();
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      const queued = (await q("SELECT count(*)::int n FROM pactaris.webhook_deliveries WHERE state='pending'"))[0]!.n;
      assert.ok(queued > 0);
      await worker.query('SELECT pactaris.webhook_sync($1,$2)', [
        instance,
        JSON.stringify([{...metadata, fingerprint: 'b'.repeat(64)}]),
      ]);
      assert.equal((await q("SELECT count(*)::int n FROM pactaris.webhook_deliveries WHERE state='pending'"))[0]!.n, 0);
      await assert.rejects(() => worker!.query('SELECT * FROM pactaris.webhook_deliveries'), /permission denied/);
      await assert.rejects(
        () =>
          worker!.query('SELECT pactaris.webhook_command($1,$2,$3,$4,false)', [
            h,
            randomUUID(),
            actor,
            {membershipId: member, operationId: randomUUID()},
          ]),
        /workspace.denied/,
      );
      assert.ok(next);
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
