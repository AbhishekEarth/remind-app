import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ReminderSchema,
  computeNextCheckinAt,
  createReminderRecord,
  createUuid,
  getChronologicalBucket,
  parseReminderInput,
} from './index.ts';

test('parses quiz category and critical urgency', () => {
  const ref = new Date('2026-12-12T10:00:00Z');
  const parsed = parseReminderInput('Remind me about my biology quiz tomorrow at 5pm', ref);
  assert.equal(parsed.category, 'quiz');
  assert.equal(parsed.urgency_tier, 'critical');
  assert.equal(parsed.title.toLowerCase().includes('biology quiz'), true);
});

test('honors mid-sentence self-correction for time', () => {
  const ref = new Date('2026-12-12T10:00:00Z');
  const parsed = parseReminderInput(
    'Submit OS assignment Friday 5pm actually make that Thursday 3pm',
    ref
  );
  assert.equal(parsed.category, 'assignment');
  assert.equal(parsed.due_at.getDay(), 4); // Thursday
  assert.equal(parsed.due_at.getHours(), 15);
});

test('groups chronological buckets accurately', () => {
  const now = new Date('2026-12-12T12:00:00');
  assert.equal(getChronologicalBucket('2026-12-12T11:00:00', now), 'OVERDUE');
  assert.equal(getChronologicalBucket('2026-12-12T18:00:00', now), 'TODAY');
  assert.equal(getChronologicalBucket('2026-12-13T09:00:00', now), 'TOMORROW');
  assert.equal(getChronologicalBucket('2026-12-15T09:00:00', now), 'LATER');
});

test('picks next pre-deadline checkin inside lead window', () => {
  const now = new Date('2026-12-12T12:00:00Z');
  const dueSoon = new Date('2026-12-12T13:00:00Z'); // 60 min away -> should pick T-30m
  const next = computeNextCheckinAt(dueSoon, [120, 30, 5], now);
  assert.equal(next.toISOString(), '2026-12-12T12:30:00.000Z');
});

test('creates valid UUID and reminder draft safely without global crypto', () => {
  const uuid = createUuid();
  assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

  const item = createReminderRecord('Pay electricity bill tomorrow 6pm', createUuid());
  const parsed = ReminderSchema.parse(item);
  assert.equal(parsed.category, 'errand');
});
