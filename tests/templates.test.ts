import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {itemRequest, templates} from '../packages/templates/index.js';
import {libraryInput} from '../packages/auth/library.js';
import {routineInput} from '../packages/auth/routines.js';
import {authorityInput} from '../packages/auth/authority.js';

const all = templates('en');

test('curated templates have unique ids, one kind each and a sensible size', () => {
  assert.equal(new Set(all.map(t => t.id)).size, all.length);
  for (const kind of ['rules', 'habits', 'catalog'] as const)
    assert.ok(all.filter(t => t.kind === kind).length >= 2, kind);
  for (const t of all) {
    assert.match(t.id, /^[a-z][a-z0-9-]{2,40}$/);
    assert.ok(Number.isInteger(t.version) && t.version >= 1);
    assert.ok(t.items.length >= 1 && t.items.length <= 8, t.id);
    assert.ok(t.name.length <= 60 && t.summary.length <= 200 && t.guidance.length <= 300, t.id);
  }
  assert.equal(templates('xx'), all);
});

test('every template item is a valid create command, created private and switched off', () => {
  const sub = randomUUID();
  for (const t of all)
    for (let i = 0; i < t.items.length; i++) {
      const targets =
        t.kind === 'habits' ? [{self: true as const}, {self: false as const, subjectId: sub}] : [undefined];
      for (const target of targets) {
        const r = itemRequest(t, i, randomUUID(), {timeZone: 'Europe/Amsterdam', target});
        if (r.module === 'library') {
          const parsed = libraryInput('documentCreate', r.body);
          assert.equal((parsed.fields as {visibility: string}).visibility, 'private');
        } else if (r.module === 'routines') routineInput('routineCreate', r.body);
        else {
          const parsed = authorityInput(r.action as 'habitSave' | 'shopSave', r.body);
          if (r.action === 'shopSave') assert.equal(parsed.listed, false);
          else assert.equal(parsed.subjectId, sub);
        }
      }
    }
});
