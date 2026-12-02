import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {migrate} from '../packages/db/migrations.js';
import {itemConditionUnits, type ItemCondition} from '../packages/auth/automation.js';
const admin = process.env.TEST_DATABASE_URL;
test(
  'item conditions: migrations, period snapshots, atomic effects, permissions, edit conflicts and retries',
  {skip: !admin, timeout: 60000},
  async () => {
    const root = new pg.Pool({connectionString: admin}),
      name = 'item_' + randomUUID().replaceAll('-', ''),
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
      for (const [role, flag] of [
        [owner, 'NOBYPASSRLS'],
        [runtime, 'NOBYPASSRLS'],
        [backup, 'BYPASSRLS'],
      ])
        await root.query(`CREATE ROLE ${role} LOGIN PASSWORD 'fixture' NOSUPERUSER NOCREATEDB NOCREATEROLE ${flag}`);
      await root.query(`CREATE DATABASE ${name} OWNER ${owner}`);
      db = new pg.Pool({connectionString: url(owner)});
      worker = new pg.Pool({connectionString: url(runtime)});
      await migrate(db, process.cwd(), 'instance', runtime, backup);
      await migrate(db, process.cwd(), 'instance', runtime, backup);
      const q = async (sql: string, args: unknown[] = []) => (await db!.query(sql, args)).rows;
      const fixture = await readFile('tests/fixtures/task_scheduler.sql', 'utf8');
      await db.query(fixture.split('-- Exercise earned points')[0]!);
      const h = '10000000-0000-4000-8000-000000000001',
        instance = '10000000-0000-4000-8000-000000000002',
        actor = '10000000-0000-4000-8000-000000000003',
        sub = '20000000-0000-4000-8000-000000000001';
      const member = (await q('SELECT id FROM pactaris.memberships WHERE account_id=$1', [actor]))[0]!.id;
      await q(
        "INSERT INTO pactaris.authority_links(household_id,id,dom_id,sub_id,state,label,is_primary) VALUES($1,$2,$3,$4,'active','Fixture',true)",
        [h, randomUUID(), member, sub],
      );
      await q('SELECT pactaris.authority_sync($1)', [h]);
      await q('UPDATE pactaris.households SET points_enabled=true WHERE id=$1', [h]);
      const habit = randomUUID();
      await q(
        "INSERT INTO pactaris.authority_habits(household_id,id,holder_id,subject_id,title,period,mode,goal,time_zone,next_period) VALUES($1,$2,$3,$4,'Fixture habit','daily','minimum',3,'UTC',current_date)",
        [h, habit, member, sub],
      );
      const condition: ItemCondition = {operator: '!', basis: 'extra', count: 0, limit: 2};
      for (const operator of ['always', '<', '>', '!'] as const)
        for (const basis of ['total', 'missing', 'extra'] as const)
          for (const total of [0, 2, 3, 4, 5, 8]) {
            const c = {...condition, operator, basis, count: 3};
            assert.equal(
              (await q('SELECT pactaris.item_condition_units($1,$2,3) n', [c, total]))[0]!.n,
              itemConditionUnits(c, total, 3),
            );
          }
      const action = {action: 'pointsAdd', points: 5, title: null, description: '', condition};
      await worker.query('SELECT pactaris.automation_attach($1,$2,$3,$4)', [
        h,
        instance,
        actor,
        {
          membershipId: member,
          operationId: habit,
          itemId: habit,
          kind: 'habit',
          automation: {
            completed: [action],
            missed: [
              {...action, action: 'pointsTake', condition: {operator: '!', basis: 'missing', count: 0, limit: 3}},
            ],
          },
        },
      ]);
      let rule = (
        await q("SELECT id FROM pactaris.automation_rules WHERE attached_id=$1 AND trigger_kind='habitReached'", [
          habit,
        ])
      )[0]!.id;
      const emit = async (day: number, total: number) => {
        await q(
          "INSERT INTO pactaris.authority_habit_results(household_id,habit_id,period_start,total,result) VALUES($1,$2,current_date-$3::integer,$4,CASE WHEN $4 >= (SELECT goal FROM pactaris.authority_habits WHERE id=$2) THEN 'reached' ELSE 'missed' END)",
          [h, habit, day, total],
        );
      };
      await emit(1, 6);
      assert.equal(
        (await q('SELECT item_total FROM pactaris.automation_events WHERE resource_id=$1', [habit]))[0]!.item_total,
        6,
      );
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal(
        (await q('SELECT sum(points)::int n FROM pactaris.point_adjustments WHERE recipient_id=$1', [sub]))[0]!.n,
        10,
      );
      await Promise.all([
        worker.query('SELECT pactaris.run_automation($1)', [instance]),
        worker.query('SELECT pactaris.run_automation($1)', [instance]),
      ]);
      assert.equal((await q('SELECT count(*)::int n FROM pactaris.automation_runs WHERE rule_id=$1', [rule]))[0]!.n, 1);
      const read = async () =>
        (
          await worker!.query('SELECT pactaris.automation_list($1,$2,$3,$4) a', [
            h,
            instance,
            actor,
            {membershipId: member, archived: false},
          ])
        ).rows[0].a.automation.rules.find((r: any) => r.ruleId === rule);
      let listed = await read();
      assert.deepEqual(listed.fields.condition, condition);
      assert.equal(listed.runs[0].points, 10);
      const save = async (account: string, mem: string, version: string, fields: any) =>
        worker!.query('SELECT pactaris.automation_save($1,$2,$3,$4)', [
          h,
          instance,
          account,
          {membershipId: mem, operationId: randomUUID(), ruleId: rule, version, fields},
        ]);
      await assert.rejects(
        () =>
          save(
            '30000000-0000-4000-8000-000000000002',
            '20000000-0000-4000-8000-000000000002',
            listed.version,
            listed.fields,
          ),
        /workspace.denied/,
      );
      await assert.rejects(
        () => save(actor, member, listed.version, {...listed.fields, subjectId: member}),
        /workspace.invalid/,
      );
      await save(actor, member, listed.version, {...listed.fields, condition: {...condition, limit: 3}});
      await assert.rejects(() => save(actor, member, listed.version, listed.fields), /workspace.conflict/);
      listed = await read();
      assert.equal(listed.fields.condition.limit, 3);
      // A pending period keeps its original goal even when the habit changes before worker execution.
      await emit(2, 5);
      await q('UPDATE pactaris.authority_habits SET goal=100 WHERE id=$1', [habit]);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal(
        (await q('SELECT sum(points)::int n FROM pactaris.point_adjustments WHERE recipient_id=$1', [sub]))[0]!.n,
        20,
      );
      // Live pause suppresses queued effects, and resume does not replay them.
      await emit(3, 105);
      await q('UPDATE pactaris.memberships SET safety_paused=true WHERE id=$1', [sub]);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      await q('UPDATE pactaris.memberships SET safety_paused=false WHERE id=$1', [sub]);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal(
        (await q('SELECT sum(points)::int n FROM pactaris.point_adjustments WHERE recipient_id=$1', [sub]))[0]!.n,
        20,
      );
      await assert.rejects(
        () =>
          worker!.query('SELECT pactaris.automation_list($1,$2,$3,$4)', [
            h,
            randomUUID(),
            actor,
            {membershipId: member, archived: false},
          ]),
        /workspace.denied/,
      );
      // Whole multiplied outcome is rolled back if its second ledger effect fails.
      await q('UPDATE pactaris.authority_habits SET goal=3 WHERE id=$1', [habit]);
      await q(
        "CREATE SEQUENCE outcome_fail_seq; CREATE FUNCTION outcome_fail() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF nextval('public.outcome_fail_seq')=2 THEN RAISE EXCEPTION 'synthetic second effect'; END IF; RETURN NEW; END$$; CREATE TRIGGER outcome_fail BEFORE INSERT ON pactaris.point_adjustments FOR EACH ROW EXECUTE FUNCTION outcome_fail()",
      );
      await emit(4, 6);
      await assert.rejects(
        () => worker!.query('SELECT pactaris.run_automation($1)', [instance]),
        /synthetic second effect/,
      );
      assert.equal(
        (await q('SELECT sum(points)::int n FROM pactaris.point_adjustments WHERE recipient_id=$1', [sub]))[0]!.n,
        20,
      );
      await q('DROP TRIGGER outcome_fail ON pactaris.point_adjustments');
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal(
        (await q('SELECT sum(points)::int n FROM pactaris.point_adjustments WHERE recipient_id=$1', [sub]))[0]!.n,
        35,
      );
      // Daily cap refuses the entire action, rather than partially applying counts.
      listed = await read();
      await save(actor, member, listed.version, {...listed.fields, dailyLimit: 8});
      await emit(5, 6);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal((await read()).runs[0].outcome, 'dailyLimit');
      assert.equal(
        (await q('SELECT sum(points)::int n FROM pactaris.point_adjustments WHERE recipient_id=$1', [sub]))[0]!.n,
        35,
      );
      // Missing count can debit once per missing completion in the same closed day.
      await worker.query('SELECT pactaris.automation_attach($1,$2,$3,$4)', [
        h,
        instance,
        actor,
        {
          membershipId: member,
          operationId: habit,
          itemId: habit,
          kind: 'habit',
          automation: {
            completed: [action],
            missed: [
              {...action, action: 'pointsTake', condition: {operator: '!', basis: 'missing', count: 0, limit: 3}},
            ],
          },
        },
      ]);
      assert.equal(
        (await q('SELECT count(*)::int n FROM pactaris.automation_rules WHERE attached_id=$1', [habit]))[0]!.n,
        2,
        'creation retry cannot duplicate actions',
      );
      rule = (
        await q("SELECT id FROM pactaris.automation_rules WHERE attached_id=$1 AND trigger_kind='habitMissed'", [habit])
      )[0]!.id;
      listed = await read();
      await save(actor, member, listed.version, {
        ...listed.fields,
        action: 'pointsTake',
        condition: {operator: '!', basis: 'missing', count: 0, limit: 3},
        dailyLimit: 20,
      });
      await emit(6, 1);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal((await read()).runs[0].points, -10);
      // Turning points off is checked at execution, not just by the editor.
      await emit(7, 1);
      await q('UPDATE pactaris.households SET points_enabled=false WHERE id=$1', [h]);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal((await read()).runs[0].outcome, 'pointsOff');
      // Earn an actual catalogue reward without a debit, while points are off.
      const catalogue = randomUUID(),
        catalogueHabit = randomUUID();
      await q('INSERT INTO pactaris.catalog_items(household_id,id,creator_membership_id) VALUES($1,$2,$3)', [
        h,
        catalogue,
        member,
      ]);
      await q('INSERT INTO pactaris.catalog_versions(household_id,item_id,version,fields) VALUES($1,$2,1,$3)', [
        h,
        catalogue,
        {
          kind: 'reward',
          title: 'Choose a film',
          description: 'An agreed movie evening',
          points: 50,
          category: '',
          position: 0,
        },
      ]);
      await q(
        "INSERT INTO pactaris.authority_habits(household_id,id,holder_id,subject_id,title,period,mode,goal,time_zone,next_period) VALUES($1,$2,$3,$4,'Catalogue fixture','daily','minimum',3,'UTC',current_date)",
        [h, catalogueHabit, member, sub],
      );
      const reward = {
        action: 'reward',
        points: null,
        title: 'Untrusted client title',
        description: 'Untrusted text',
        catalogSelection: {itemId: catalogue, version: '1'},
        condition: {operator: '!', basis: 'extra', count: 0, limit: 2},
      };
      const attach = {
        membershipId: member,
        operationId: catalogueHabit,
        itemId: catalogueHabit,
        kind: 'habit',
        automation: {
          completed: [reward],
          missed: [
            {action: 'punishment', points: null, title: 'Agreed consequence', description: 'Saved consequence text'},
          ],
        },
      };
      await assert.rejects(
        () =>
          worker!.query('SELECT pactaris.automation_attach($1,$2,$3,$4)', [
            h,
            instance,
            actor,
            {
              ...attach,
              automation: {completed: [{...reward, catalogSelection: {itemId: catalogue, version: '2'}}], missed: []},
            },
          ]),
        /workspace.conflict/,
      );
      await worker.query('SELECT pactaris.automation_attach($1,$2,$3,$4)', [h, instance, actor, attach]);
      const rewardRule = (
        await q("SELECT id FROM pactaris.automation_rules WHERE attached_id=$1 AND action_kind='reward'", [
          catalogueHabit,
        ])
      )[0]!.id;
      const project = async (account: string, mem: string) =>
        (
          await worker!.query('SELECT pactaris.automation_list($1,$2,$3,$4) a', [
            h,
            instance,
            account,
            {membershipId: mem, archived: false},
          ])
        ).rows[0].a.automation.rules.find((r: any) => r.ruleId === rewardRule);
      assert.equal((await project(actor, member)).fields.title, 'Choose a film');
      assert.equal(
        (await project('30000000-0000-4000-8000-000000000001', sub)).fields.catalogSelection,
        undefined,
        'recipient sees terms without private catalogue reference',
      );
      const result = async (day: number, total: number) =>
        q(
          "INSERT INTO pactaris.authority_habit_results(household_id,habit_id,period_start,total,result) VALUES($1,$2,current_date-$3::integer,$4,CASE WHEN $4>=3 THEN 'reached' ELSE 'missed' END)",
          [h, catalogueHabit, day, total],
        );
      await result(1, 5);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      let earned = await q("SELECT * FROM pactaris.reward_redemptions WHERE terms->>'source'='automation'");
      assert.equal(earned.length, 2);
      assert.ok(earned.every(r => r.points === 0 && r.state === 'requested' && r.terms.title === 'Choose a film'));
      assert.equal((await q('SELECT count(*)::int n FROM pactaris.reward_point_entries'))[0]!.n, 0);
      // The sub sees a 'reward' notice per granted reward, from the Dom; no invisible 'automation' notice is stored for them.
      const rewardNotices = await q(
        "SELECT resource_id,actor_id FROM pactaris.member_notices WHERE household_id=$1 AND recipient_id=$2 AND kind='reward'",
        [h, sub],
      );
      assert.deepEqual(rewardNotices.map(n => n.resource_id).sort(), earned.map(r => r.id).sort());
      assert.ok(rewardNotices.every(n => n.actor_id === member));
      assert.equal(
        (
          await q(
            "SELECT count(*)::int n FROM pactaris.member_notices WHERE household_id=$1 AND recipient_id=$2 AND kind='automation'",
            [h, sub],
          )
        )[0]!.n,
        0,
      );
      assert.equal(
        (await q('SELECT pactaris.notice_visible($1,$2,$3,$4) v', [h, sub, 'reward', earned[0]!.id]))[0]!.v,
        true,
      );
      assert.equal(
        (await q('SELECT pactaris.notice_visible($1,$2,$3,$4) v', [h, member, 'reward', earned[0]!.id]))[0]!.v,
        false,
      );
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal(
        (await q("SELECT count(*)::int n FROM pactaris.reward_redemptions WHERE terms->>'source'='automation'"))[0]!.n,
        2,
      );
      // Fulfilment is a separate recorded action; it still costs zero points.
      await worker.query("SELECT pactaris.reward_redemption_command($1,$2,$3,$4,'redemptionFulfill',$5,$6)", [
        h,
        instance,
        actor,
        randomUUID(),
        {membershipId: member, redemptionId: earned[0]!.id, version: '1'},
        'a'.repeat(64),
      ]);
      assert.equal(
        (await q('SELECT state FROM pactaris.reward_redemptions WHERE id=$1', [earned[0]!.id]))[0]!.state,
        'fulfilled',
      );
      await q('INSERT INTO pactaris.catalog_versions(household_id,item_id,version,fields) VALUES($1,$2,2,$3)', [
        h,
        catalogue,
        {kind: 'reward', title: 'New reward', description: 'Changed', points: 500, category: '', position: 0},
      ]);
      await q('UPDATE pactaris.catalog_items SET version=2 WHERE id=$1', [catalogue]);
      await result(2, 4);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      earned = await q("SELECT * FROM pactaris.reward_redemptions WHERE terms->>'source'='automation'");
      assert.equal(earned.length, 3);
      assert.ok(
        earned.every(r => r.terms.title === 'Choose a film'),
        'saved terms remain pinned',
      );
      await result(3, 0);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal(
        (await q("SELECT count(*)::int n FROM pactaris.partner_tasks WHERE fields->>'title'='Agreed consequence'"))[0]!
          .n,
        1,
      );
      await q("UPDATE pactaris.catalog_items SET state='archived' WHERE id=$1", [catalogue]);
      await result(4, 4);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal((await project(actor, member)).runs[0].outcome, 'blocked');
      // Standalone save and attached editing bind only current own catalogue versions.
      await q("UPDATE pactaris.catalog_items SET state='draft' WHERE id=$1", [catalogue]);
      const savedReward = await project(actor, member);
      await assert.rejects(
        () =>
          worker!.query('SELECT pactaris.automation_save($1,$2,$3,$4)', [
            h,
            instance,
            actor,
            {
              membershipId: member,
              operationId: randomUUID(),
              ruleId: rewardRule,
              version: savedReward.version,
              fields: savedReward.fields,
            },
          ]),
        /workspace.conflict/,
      );
      await worker.query('SELECT pactaris.automation_save($1,$2,$3,$4)', [
        h,
        instance,
        actor,
        {
          membershipId: member,
          operationId: randomUUID(),
          ruleId: rewardRule,
          version: savedReward.version,
          fields: {...savedReward.fields, catalogSelection: {itemId: catalogue, version: '2'}},
        },
      ]);
      assert.equal((await project(actor, member)).fields.title, 'New reward');
      const standalone = randomUUID(),
        standaloneFields = {
          ...savedReward.fields,
          condition: {operator: 'always', basis: 'total', count: 0, limit: 1},
          catalogSelection: {itemId: catalogue, version: '2'},
        };
      await worker.query('SELECT pactaris.automation_save($1,$2,$3,$4)', [
        h,
        instance,
        actor,
        {membershipId: member, operationId: standalone, ruleId: null, version: null, fields: standaloneFields},
      ]);
      assert.equal(
        (await q('SELECT action_catalog_version::int v FROM pactaris.automation_rules WHERE id=$1', [standalone]))[0]!
          .v,
        2,
      );
      await assert.rejects(
        () =>
          worker!.query('SELECT pactaris.automation_save($1,$2,$3,$4)', [
            h,
            instance,
            '30000000-0000-4000-8000-000000000002',
            {
              membershipId: '20000000-0000-4000-8000-000000000002',
              operationId: randomUUID(),
              ruleId: null,
              version: null,
              fields: standaloneFields,
            },
          ]),
        /workspace.conflict/,
      );
      // Ending outcome authority suppresses queued effects permanently.
      await q('UPDATE pactaris.households SET points_enabled=true WHERE id=$1', [h]);
      await emit(8, 1);
      await q("UPDATE pactaris.authority_links SET state='ended' WHERE household_id=$1", [h]);
      await worker.query('SELECT pactaris.run_automation($1)', [instance]);
      assert.equal((await read()).runs[0].outcome, 'noRight');
      // Runtime remains unable to inspect private tables or bypass the wrapper.
      await assert.rejects(() => worker!.query('SELECT * FROM pactaris.automation_rules'), /permission denied/);
    } finally {
      await worker?.end();
      await db?.end();
      await root.query(`DROP DATABASE IF EXISTS ${name}`);
      for (const r of [owner, runtime, backup]) await root.query(`DROP ROLE IF EXISTS ${r}`);
      await root.end();
    }
  },
);
