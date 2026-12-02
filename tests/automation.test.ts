import test from 'node:test';
import assert from 'node:assert/strict';
import {automationListing, validAutomationFields} from '../packages/auth/automation.js';
import {workspaceInput} from '../packages/auth/workspace.js';

const subject = '22222222-2222-4222-8222-222222222222';
const fields = {
  name: 'Missed habits',
  subjectId: subject,
  trigger: 'habitMissed',
  resourceId: null,
  threshold: 3,
  windowDays: 7,
  action: 'pointsTake',
  points: 5,
  title: null,
  description: '',
  dailyLimit: 1,
};
test('rule fields are strict and consistent with their action', () => {
  assert.equal(validAutomationFields(fields), true);
  assert.equal(validAutomationFields({...fields, points: null}), false);
  assert.equal(validAutomationFields({...fields, action: 'notice'}), false);
  assert.equal(validAutomationFields({...fields, action: 'notice', points: null}), true);
  assert.equal(
    validAutomationFields({
      ...fields,
      action: 'punishment',
      points: null,
      title: 'Lines',
      description: 'Write 50 lines',
    }),
    true,
  );
  assert.equal(validAutomationFields({...fields, action: 'punishment', points: null, title: null}), false);
  assert.equal(validAutomationFields({...fields, description: 'Only for punishments'}), false);
  assert.equal(validAutomationFields({...fields, threshold: 51}), false);
  assert.equal(validAutomationFields({...fields, windowDays: 0}), false);
  assert.equal(validAutomationFields({...fields, trigger: 'breach', resourceId: subject}), false);
  assert.equal(validAutomationFields({...fields, trigger: 'deviceShock'}), false);
  assert.equal(validAutomationFields({...fields, extra: true}), false);
});
test('workspace input for automation actions', () => {
  const operationId = '11111111-1111-4111-8111-111111111111';
  assert.ok(workspaceInput('automationSave', {operationId, ruleId: null, version: null, fields}));
  assert.throws(() => workspaceInput('automationSave', {operationId, ruleId: null, version: '1', fields}));
  assert.throws(() => workspaceInput('automationSave', {operationId, ruleId: subject, version: null, fields}));
  assert.ok(workspaceInput('automationState', {operationId, ruleId: subject, version: '2', state: 'paused'}));
  assert.throws(() =>
    workspaceInput('automationState', {operationId, ruleId: subject, version: '2', state: 'deleted'}),
  );
  assert.ok(workspaceInput('automationList', {operationId, archived: false}));
  assert.throws(() => workspaceInput('automationList', {operationId}));
});
test('the listing from the Instance is checked', () => {
  const rule = {
    ruleId: subject,
    version: '1',
    state: 'active',
    mine: true,
    ownerId: subject,
    ownerName: 'Alex',
    subjectId: subject,
    subjectName: 'Sam',
    planPaused: false,
    attachedTo: null,
    fields,
    resourceTitle: null,
    runs: [{outcome: 'applied', at: '2026-11-28T10:00:00.000Z', points: -5}],
  };
  const listing = {
    rules: [rule],
    people: [{id: subject, name: 'Sam', self: false, items: [{kind: 'habit', id: subject, title: 'Water'}]}],
    limit: 2,
    pointsEnabled: true,
  };
  assert.deepEqual(automationListing(listing), listing);
  assert.throws(() =>
    automationListing({
      ...listing,
      rules: [{...rule, runs: [{outcome: 'counted', at: rule.runs[0]!.at, points: null}]}],
    }),
  );
  assert.throws(() =>
    automationListing({
      ...listing,
      people: [{...listing.people[0], items: [{kind: 'shell', id: subject, title: 'x'}]}],
    }),
  );
});
