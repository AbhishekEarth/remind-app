import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ReminderSchema,
  applyReminderEdit,
  computeCheckinMilestones,
  computeNextCheckinAt,
  createReminderRecord,
  createUuid,
  getChronologicalBucket,
  mergeReminders,
  parseReminderInput,
  selectBestSpeechTranscript,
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
  assert.equal(parsed.title, 'Submit OS assignment');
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

test('disambiguates bare PM hours, morning default, and end-of-day phrases', () => {
  const lateNight = new Date('2026-12-13T22:30:00');
  const bareFive = parseReminderInput('OS quiz at 5', lateNight);
  assert.equal(bareFive.due_at.getHours(), 17);
  assert.equal(bareFive.due_at.getDate(), 14);
  assert.equal(bareFive.parsedTimeWasExplicit, true);

  const morningViva = parseReminderInput('Hey remind me to prepare viva tomorrow morning', lateNight);
  assert.equal(morningViva.due_at.getHours(), 9);
  assert.equal(morningViva.title.toLowerCase(), 'prepare viva');

  const morningNow = new Date('2026-12-13T10:00:00');
  const eodRent = parseReminderInput('Pay rent end of day', morningNow);
  assert.equal(eodRent.due_at.getHours(), 18);
  assert.equal(eodRent.title, 'Pay rent');
});

test('selects speech alternative with clearest temporal match and builds milestones', () => {
  const ref = new Date('2026-12-13T10:00:00');
  const chosen = selectBestSpeechTranscript(
    [
      { transcript: 'quiz at', confidence: 0.72 },
      { transcript: 'OS quiz tomorrow at 5pm', confidence: 0.7 },
    ],
    ref
  );
  assert.equal(chosen, 'OS quiz tomorrow at 5pm');

  const milestones = computeCheckinMilestones(new Date('2026-12-13T15:00:00'), 'critical', ref);
  assert.equal(milestones.length, 4);
});

test('merges local unsynced reminders cleanly without data loss', () => {
  const uid = createUuid();
  const localOnly = createReminderRecord('Offline errand tomorrow 4pm', 'local-user');
  const remoteOnly = createReminderRecord('Laptop assignment tomorrow 6pm', uid);

  const merged = mergeReminders([localOnly], [remoteOnly], [localOnly.id], uid);
  assert.equal(merged.length, 2);
  const promoted = merged.find((item) => item.id === localOnly.id);
  assert.equal(promoted?.user_id, uid);

  const afterDelete = mergeReminders(merged, [remoteOnly], [], uid, [remoteOnly.id]);
  assert.equal(afterDelete.some((item) => item.id === remoteOnly.id), false);
});

test('strips clipped trailing words and supports re-parsed edits cleanly', () => {
  const ref = new Date('2026-12-13T11:20:00');
  const clipped = parseReminderInput(
    'remind me that I have to complete my product launch video of',
    ref
  );
  assert.equal(clipped.title, 'complete my product launch video');
  assert.equal(clipped.parsedTimeWasExplicit, false);

  const draft = createReminderRecord(clipped.title, 'local-user', ref);
  const edited = applyReminderEdit(draft, 'complete my product launch video tomorrow 10am', ref);
  assert.equal(edited.title, 'complete my product launch video');
  assert.equal(new Date(edited.due_at).getHours(), 10);
});
