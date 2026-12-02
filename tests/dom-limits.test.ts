import test from 'node:test';
import assert from 'node:assert/strict';
import {limitsView, validLimitsHidden} from '../packages/auth/dom-limits.js';
import {workspaceInput} from '../packages/auth/workspace.js';

const id = '22222222-2222-4222-8222-222222222222',
  operationId = '11111111-1111-4111-8111-111111111111';
test('hidden fields are a set of known limit fields', () => {
  assert.equal(validLimitsHidden([]), true);
  assert.equal(validLimitsHidden(['hard', 'signal']), true);
  assert.equal(validLimitsHidden(['hard', 'hard']), false);
  assert.equal(validLimitsHidden(['password']), false);
  assert.ok(workspaceInput('limitsSharing', {operationId, hidden: ['soft']}));
  assert.throws(() => workspaceInput('limitsSharing', {operationId, hidden: 'soft'}));
  assert.ok(workspaceInput('limitsView', {operationId, subjectId: id}));
});
test('a Dom never receives a field the sub hid', () => {
  const view = {self: false, subjectId: id, hidden: ['hard'], fields: {signal: 'Red', blockedActivities: ['session']}};
  assert.deepEqual(limitsView(view), view);
  assert.throws(() => limitsView({...view, fields: {...view.fields, hard: 'No marks'}}), /routing.response/);
  assert.throws(() => limitsView({...view, fields: {blockedActivities: ['device']}}), /routing.response/);
  assert.throws(() => limitsView({...view, fields: {signal: 'x'.repeat(81)}}), /routing.response/);
  const own = {self: true, subjectId: id, hidden: [], readers: [{id, name: 'Alex'}]};
  assert.deepEqual(limitsView(own), own);
});
