import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
  PartnerPanel,
  SeriesScheduleSummary,
  AssignmentPolicies,
  missingRequiredProof,
} from '../apps/instance/web/partner.js';
import {partnerInput} from '../packages/auth/partner.js';
const fields = {title: 'A voluntary task', description: 'Shared scope\nSecond line', priority: 'normal', dueAt: null};
const offer = {
  operationId: randomUUID(),
  agreementId: randomUUID(),
  agreementVersion: '1',
  assigneeId: randomUUID(),
  epoch: '1',
  safetyVersion: 'a'.repeat(32),
  fields,
};
test('participant task offers require an exact scope and cannot choose creator, reviewer or acceptance', () => {
  assert.deepEqual(partnerInput('partnerOffer', offer), offer);
  for (const extra of [
    {creatorId: randomUUID()},
    {reviewerId: randomUUID()},
    {accepted: true},
    {state: 'done'},
    {reward: 10},
  ])
    assert.throws(() => partnerInput('partnerOffer', {...offer, ...extra}), {kind: 'invalid'});
  for (const patch of [
    {safetyVersion: 'bypass'},
    {epoch: 1},
    {agreementVersion: '0'},
    {assigneeId: 'self'},
    {fields: {...fields, priority: ['normal']}},
    {fields: {...fields, dueAt: '2026-02-30T00:00:00.000Z'}},
  ])
    assert.throws(() => partnerInput('partnerOffer', {...offer, ...patch}), {kind: 'invalid'});
});
test('safe refusal needs no new consent grant; progress needs versioned scope and bounded submission', () => {
  const refusal = {operationId: randomUUID(), taskId: randomUUID(), version: '2'};
  assert.deepEqual(partnerInput('partnerDecline', refusal), refusal);
  assert.deepEqual(partnerInput('partnerCancel', refusal), refusal);
  assert.throws(() => partnerInput('partnerAccept', refusal), {kind: 'invalid'});
  const submit = {...refusal, epoch: '1', safetyVersion: 'a'.repeat(32), note: 'My work\nA second line'};
  assert.deepEqual(partnerInput('partnerSubmit', submit), submit);
  assert.throws(() => partnerInput('partnerSubmit', {...submit, note: ''}), {kind: 'invalid'});
  assert.throws(() => partnerInput('partnerSubmit', {...submit, note: '\u0000'}), {kind: 'invalid'});
  assert.throws(
    () => partnerInput('partnerRead', {operationId: randomUUID(), taskId: refusal.taskId, afterVersion: '0'}),
    {kind: 'invalid'},
  );
});
test('participant workspace states privacy and voluntary acceptance without changing private task setup', () => {
  const html = renderToStaticMarkup(
    React.createElement(PartnerPanel, {
      householdId: randomUUID(),
      session: {csrfToken: 'fixture'},
      language: 'en',
      format: 'en-GB',
      timeZone: 'UTC',
    }),
  );
  assert.match(html, /Shared tasks/);
  assert.match(html, /Give a task/);
  assert.match(html, /Offers and agreements/);
  assert.doesNotMatch(html, /Create a participant task/);
  assert.match(html, /Only the two of you/);
  assert.doesNotMatch(html, /automatically accepted|Grant points/);
});

test('standing authority inputs bind exact direction, policy version and mode; revocation needs no consent packet', () => {
  const {fields: unused, ...scope} = offer,
    proposal = {...scope, mode: 'direct'};
  assert.deepEqual(partnerInput('partnerPolicyPropose', proposal), proposal);
  assert.throws(() => partnerInput('partnerPolicyPropose', {...proposal, mode: 'admin'}), {kind: 'invalid'});
  assert.throws(() => partnerInput('partnerPolicyPropose', {...proposal, accepted: true}), {kind: 'invalid'});
  const assignment = {...offer, policyId: randomUUID(), policyVersion: '2'};
  assert.deepEqual(partnerInput('partnerAssign', assignment), assignment);
  for (const patch of [{policyVersion: '0'}, {policyVersion: 2}, {policyId: 'global-dom'}, {state: 'accepted'}])
    assert.throws(() => partnerInput('partnerAssign', {...assignment, ...patch}), {kind: 'invalid'});
  const revoke = {operationId: randomUUID(), policyId: assignment.policyId, version: '2'};
  assert.deepEqual(partnerInput('partnerPolicyRevoke', revoke), revoke);
  assert.throws(() => partnerInput('partnerPolicyAccept', revoke), {kind: 'invalid'});
  assert.deepEqual(partnerInput('partnerPolicyList', {operationId: offer.operationId}), {
    operationId: offer.operationId,
  });
});
test('only the recipient sees adoption; standing direction and direct mode are explicit', () => {
  const policy = {
    policyId: randomUUID(),
    version: '1',
    agreementLabel: 'Scoped agreement',
    creatorName: 'Creator',
    assigneeName: 'Recipient',
    agreementId: offer.agreementId,
    agreementVersion: '1',
    creatorId: randomUUID(),
    assigneeId: offer.assigneeId,
    mode: 'direct' as const,
    state: 'proposed' as const,
    epoch: '1',
    safetyVersion: 'a'.repeat(32),
  };
  const render = (actorId: string) =>
    renderToStaticMarkup(
      React.createElement(AssignmentPolicies, {
        policies: [policy],
        actorId,
        blocked: false,
        language: 'en',
        onAction: () => {},
      }),
    );
  assert.match(render(policy.assigneeId), /Accept permission to receive tasks/);
  assert.doesNotMatch(render(policy.creatorId), /Accept permission to receive tasks/);
  assert.match(render(policy.assigneeId), /no acceptance per task/);
  assert.match(render(policy.creatorId), /Withdraw or decline permission/);
});

test('personal to-do query is supported without client-selected membership authority', () => {
  const op = randomUUID();
  assert.equal(partnerInput('partnerList', {operationId: op, filter: 'todo'}).filter, 'todo');
  assert.throws(() => partnerInput('partnerList', {operationId: op, filter: 'todo', assigneeId: randomUUID()}), {
    kind: 'invalid',
  });
});

test('series summary preserves the scheduled wall time and identifies the weekdays and due duration', () => {
  const html = renderToStaticMarkup(
    React.createElement(SeriesScheduleSummary, {
      schedule: {
        period: 'weekly',
        startDate: '2026-10-25',
        endDate: '2026-11-22',
        availableTime: '02:30',
        weekdays: [1, 7],
        timeZone: 'Europe/Amsterdam',
        dueMinutes: 90,
      },
      language: 'en',
      format: 'en-GB',
    }),
  );
  for (const value of [
    /Monday and Sunday/,
    /dateTime="2026-10-25"/,
    /dateTime="2026-11-22"/,
    /02:30/,
    /Europe\/Amsterdam/,
    /90 minutes/,
  ])
    assert.match(html, value);
});

test('task photo proof requirement is an optional boolean for offers and scheduled tasks', () => {
  const required = {...offer, fields: {...fields, proofRequired: true}};
  assert.deepEqual(partnerInput('partnerOffer', required), required);
  assert.deepEqual(partnerInput('partnerOffer', {...offer, fields: {...fields, proofRequired: false}}).fields, {
    ...fields,
    proofRequired: false,
  });
  for (const value of ['true', 1, null])
    assert.throws(() => partnerInput('partnerOffer', {...offer, fields: {...fields, proofRequired: value}}), {
      kind: 'invalid',
    });
});

test('submission requires an available, unbound and unexpired photo only when requested', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const proof = {
    proofId: randomUUID(),
    type: 'image/jpeg' as const,
    state: 'stored' as const,
    bound: false,
    available: true,
    consumes: false,
    expiresAt: '2026-01-01T13:00:00Z',
  };
  assert.equal(missingRequiredProof({proofRequired: false, proof: null}, now), false);
  assert.equal(missingRequiredProof({proofRequired: true, proof: null}, now), true);
  assert.equal(missingRequiredProof({proofRequired: true, proof}, now), false);
  for (const change of [
    {bound: true},
    {available: false},
    {state: 'removed' as const},
    {expiresAt: '2026-01-01T11:00:00Z'},
  ])
    assert.equal(missingRequiredProof({proofRequired: true, proof: {...proof, ...change}}, now), true);
});
