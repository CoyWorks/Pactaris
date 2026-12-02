import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {publicIPv4, webhookUrl, webhookSignature, endpointFingerprint} from '../apps/instance/webhook-delivery.js';
import {validAutomationFields, validAttachedAutomationConfig} from '../packages/auth/automation.js';
import {isWorkspaceAction} from '../packages/auth/workspace-actions.js';
const id = '11111111-1111-4111-8111-111111111111';
test('webhook destinations cannot reach private/reserved networks or change HTTPS trust', () => {
  for (const ip of [
    '127.0.0.1',
    '0.0.0.0',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '198.18.0.1',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::ffff:127.0.0.1',
  ])
    assert.equal(publicIPv4(ip), false, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34']) assert.equal(publicIPv4(ip), true);
  for (const url of [
    'http://example.com',
    'https://localhost/a',
    'https://127.1/a',
    'https://2130706433/a',
    'https://[::1]/a',
    'https://example.com:9443/a',
    'https://user:password@example.com/a',
    'https://example.com/a#fragment',
  ])
    assert.throws(() => webhookUrl(url), url);
  assert.equal(webhookUrl('https://example.com/a?token=opaque').hostname, 'example.com');
});
test('signature authenticates exact body, delivery ID and timestamp; config changes invalidate the destination fingerprint', () => {
  const secret = 'ab'.repeat(32),
    body = JSON.stringify({schemaVersion: 1, id, automation: {reference: 'CRM-1842'}}),
    timestamp = '1796036400';
  const expected =
    'v1=' +
    createHmac('sha256', Buffer.from(secret, 'hex'))
      .update(timestamp + '.' + id + '.' + body)
      .digest('hex');
  assert.equal(webhookSignature(secret, id, timestamp, body), expected);
  assert.notEqual(webhookSignature(secret, id, timestamp, body + ' '), expected);
  const e = {id, ownerId: id, householdId: id, name: 'Fixture', url: 'https://example.com/hook', secret};
  assert.notEqual(endpointFingerprint(e), endpointFingerprint({...e, url: 'https://other.example/hook'}));
  assert.notEqual(endpointFingerprint(e), endpointFingerprint({...e, secret: 'cd'.repeat(32)}));
});
test('strict webhook configuration preserves a useful external reference and cannot forge another consent subject', () => {
  const fields = {
    name: 'External workflow',
    subjectId: id,
    trigger: 'taskDone',
    resourceId: null,
    threshold: 1,
    windowDays: 1,
    action: 'webhook',
    points: null,
    title: null,
    description: 'Task notification',
    dailyLimit: 3,
    webhookId: id,
    webhookReference: 'CRM-1842',
  };
  assert.equal(validAutomationFields(fields), true);
  assert.equal(validAutomationFields({...fields, webhookId: 'invalid'}), false);
  assert.equal(validAutomationFields({...fields, webhookReference: 'x\ny'}), false);
  assert.equal(validAutomationFields({...fields, action: 'notice'}), false);
  assert.equal(
    validAttachedAutomationConfig({
      completed: [
        {action: 'webhook', points: null, title: null, description: '', webhookId: id, webhookReference: 'CRM-1842'},
      ],
      missed: [],
    }),
    true,
  );
  // Owner decision, 2 December 2026: notifications are the sender's own; there is no approval action any more.
  assert.equal(isWorkspaceAction('webhookConsent'), false);
});
