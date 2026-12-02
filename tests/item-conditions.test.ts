import test from 'node:test';
import assert from 'node:assert/strict';
import {
  itemConditionUnits,
  validItemCondition,
  validAttachedAutomationConfig,
  type ItemCondition,
} from '../packages/auth/automation.js';
import {workspaceInput} from '../packages/auth/workspace.js';
import {migrations} from '../packages/db/migrations.js';
const c: ItemCondition = {operator: '!', basis: 'extra', count: 0, limit: 2};
test('extra count boundaries and configurable caps', () => {
  for (const [total, expected] of [
    [0, 0],
    [2, 0],
    [3, 0],
    [4, 1],
    [5, 2],
    [6, 2],
    [1000, 2],
  ])
    assert.equal(itemConditionUnits(c, total!, 3), expected);
  assert.equal(itemConditionUnits({...c, limit: 7}, 10, 3), 7);
  assert.equal(itemConditionUnits({...c, basis: 'missing', limit: 20}, 1, 4), 3);
  assert.equal(itemConditionUnits({...c, basis: 'total', count: 2, limit: 20}, 5, 1), 3);
  for (const op of ['<', '>'] as const) {
    assert.equal(itemConditionUnits({...c, operator: op, basis: 'total', count: 3}, 3, 1), 0);
  }
  assert.equal(itemConditionUnits({...c, operator: '<', basis: 'total', count: 3}, 2, 1), 1);
  assert.equal(itemConditionUnits({...c, operator: '>', basis: 'total', count: 3}, 4, 1), 1);
});
test('strict condition validation at item creation and later edit', () => {
  assert.ok(validItemCondition(c));
  for (const bad of [
    {...c, count: -1},
    {...c, count: 1.2},
    {...c, limit: 21},
    {...c, operator: 'eval'},
    {...c, basis: 'balance'},
    {...c, extra: 1},
    {...c, count: '3'},
    null,
  ])
    assert.equal(validItemCondition(bad), false);
  const action = {action: 'pointsAdd', points: 5, title: null, description: '', condition: c};
  assert.ok(validAttachedAutomationConfig({completed: [action], missed: []}));
  assert.equal(
    validAttachedAutomationConfig({completed: [{...action, condition: {...c, limit: 0}}], missed: []}),
    false,
  );
  const id = '11111111-1111-4111-8111-111111111111';
  const fields = {
    name: 'Extra',
    subjectId: id,
    trigger: 'habitReached',
    resourceId: id,
    threshold: 1,
    windowDays: 1,
    dailyLimit: 20,
    ...action,
  };
  assert.ok(workspaceInput('automationSave', {operationId: id, ruleId: id, version: '1', fields}));
  assert.throws(() =>
    workspaceInput('automationSave', {
      operationId: id,
      ruleId: id,
      version: '1',
      fields: {...fields, condition: {...c, operator: '='}},
    }),
  );
});
test('all item outcome migrations are registered with valid byte checksums', async () => {
  const entries = await migrations(process.cwd(), 'instance');
  for (const id of ['0078_attached_automations', '0079_item_outcome_actions', '0080_item_conditions'])
    assert.equal(entries.filter(e => e.id === id).length, 1);
});

test('catalogue rewards require a pinned selection; other actions reject one', () => {
  const ref = {itemId: '11111111-1111-4111-8111-111111111111', version: '1'};
  const reward = {
    action: 'reward',
    points: null,
    title: 'An evening',
    description: 'Saved terms',
    catalogSelection: ref,
  };
  assert.ok(validAttachedAutomationConfig({completed: [reward], missed: []}));
  for (const bad of [
    {...reward, catalogSelection: undefined},
    {...reward, catalogSelection: {...ref, version: '0'}},
    {...reward, points: 5},
    {...reward, action: 'notice'},
  ])
    assert.equal(validAttachedAutomationConfig({completed: [bad], missed: []}), false);
});
