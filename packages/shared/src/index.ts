import * as chrono from 'chrono-node';
import { z } from 'zod';

export const ReminderCategorySchema = z.enum(['quiz', 'assignment', 'errand', 'other']);
export type ReminderCategory = z.infer<typeof ReminderCategorySchema>;

export const UrgencyTierSchema = z.enum(['critical', 'normal']);
export type UrgencyTier = z.infer<typeof UrgencyTierSchema>;

export const ReminderStatusSchema = z.enum([
  'scheduled',
  'nudging',
  'snoozed',
  'completed',
  'overdue',
]);
export type ReminderStatus = z.infer<typeof ReminderStatusSchema>;

export const DevicePlatformSchema = z.enum(['android', 'ios', 'web']);
export type DevicePlatform = z.infer<typeof DevicePlatformSchema>;

export const ReminderSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  title: z.string().min(1).max(280),
  raw_transcript: z.string().nullable().optional(),
  category: ReminderCategorySchema.default('other'),
  urgency_tier: UrgencyTierSchema.default('normal'),
  status: ReminderStatusSchema.default('scheduled'),
  due_at: z.string().datetime(),
  iana_timezone: z.string().min(1).default('UTC'),
  next_checkin_at: z.string().datetime().nullable(),
  escalation_count: z.number().int().min(0).default(0),
  max_escalations: z.number().int().min(1).max(10).default(3),
  completed_at: z.string().datetime().nullable().optional(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type Reminder = z.infer<typeof ReminderSchema>;

export type ChronologicalBucket = 'OVERDUE' | 'TODAY' | 'TOMORROW' | 'LATER';

export interface ParsedReminderDraft {
  title: string;
  category: ReminderCategory;
  urgency_tier: UrgencyTier;
  due_at: Date;
  matchedDateText: string | null;
  matchedDateIndex: number | null;
}

const SELF_CORRECTION_MARKERS = /\b(?:actually|wait|no,?\s*make that|instead|sorry)\b/i;

function inferCategoryAndUrgency(text: string): {
  category: ReminderCategory;
  urgency_tier: UrgencyTier;
} {
  const lower = text.toLowerCase();
  if (/\b(quiz|exam|test|midterm|viva)\b/.test(lower)) {
    return { category: 'quiz', urgency_tier: 'critical' };
  }
  if (/\b(assignment|homework|lab|project|submit|submission|essay|paper)\b/.test(lower)) {
    return { category: 'assignment', urgency_tier: 'critical' };
  }
  if (/\b(buy|grocer|errand|pick up|laundry|pay|call|mail|bank)\b/.test(lower)) {
    return { category: 'errand', urgency_tier: 'normal' };
  }
  return { category: 'other', urgency_tier: 'normal' };
}

/**
 * Deterministic $0 natural-language reminder parser.
 * Handles mid-sentence self-corrections (e.g., "Friday... actually make that Thursday 4pm")
 * by prioritizing the final temporal match in the utterance.
 */
export function parseReminderInput(
  input: string,
  referenceDate: Date = new Date()
): ParsedReminderDraft {
  const trimmed = input.trim();
  const results = chrono.parse(trimmed, referenceDate, { forwardDate: true });

  let chosenMatch = results.length > 0 ? results[results.length - 1] : null;
  if (results.length > 1 && SELF_CORRECTION_MARKERS.test(trimmed)) {
    chosenMatch = results[results.length - 1];
  } else if (results.length > 0) {
    chosenMatch = results[results.length - 1];
  }

  const defaultDue = new Date(referenceDate.getTime() + 60 * 60 * 1000);
  const dueAt = chosenMatch ? chosenMatch.start.date() : defaultDue;

  let cleanedTitle = trimmed
    .replace(/^(?:remind me to|remind me about|remind me|remember to|don't forget to)\s+/i, '')
    .trim();

  if (chosenMatch && cleanedTitle.includes(chosenMatch.text)) {
    cleanedTitle = cleanedTitle.replace(chosenMatch.text, '').replace(/\s{2,}/g, ' ').trim();
  }

  cleanedTitle = cleanedTitle.replace(/[,\s]+(?:at|on|by|for)$/i, '').trim() || trimmed;

  const { category, urgency_tier } = inferCategoryAndUrgency(trimmed);

  return {
    title: cleanedTitle.slice(0, 280),
    category,
    urgency_tier,
    due_at: dueAt,
    matchedDateText: chosenMatch ? chosenMatch.text : null,
    matchedDateIndex: chosenMatch ? chosenMatch.index : null,
  };
}

/**
 * Groups an active reminder into Due-style chronological urgency buckets
 * based on local calendar day boundaries.
 */
export function getChronologicalBucket(dueAtIso: string, now: Date = new Date()): ChronologicalBucket {
  const due = new Date(dueAtIso);
  if (due.getTime() < now.getTime()) {
    return 'OVERDUE';
  }

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfTomorrow = new Date(startOfToday.getTime() + 24 * 60 * 60 * 1000);
  const startOfDayAfter = new Date(startOfTomorrow.getTime() + 24 * 60 * 60 * 1000);

  if (due < startOfTomorrow) return 'TODAY';
  if (due < startOfDayAfter) return 'TOMORROW';
  return 'LATER';
}

/**
 * Computes the next accountability check-in timestamp prior to due_at.
 */
export function computeNextCheckinAt(
  dueAt: Date,
  leadMinutes: number[] = [120, 30, 5],
  now: Date = new Date()
): Date {
  const sortedDescending = [...leadMinutes].sort((a, b) => b - a);
  for (const mins of sortedDescending) {
    const candidate = new Date(dueAt.getTime() - mins * 60 * 1000);
    if (candidate.getTime() > now.getTime()) {
      return candidate;
    }
  }
  return dueAt;
}

/**
 * Generates an RFC-4122 v4 UUID safely across Web, Node, and React Native Hermes.
 */
export function createUuid(): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const rand = Math.floor(Math.random() * 16);
    const val = ch === 'x' ? rand : (rand & 0x3) | 0x8;
    return val.toString(16);
  });
}

/**
 * Builds a complete client-side Reminder draft from natural-language text or voice transcript.
 */
export function createReminderRecord(
  inputText: string,
  userId = 'local-user',
  now: Date = new Date()
): Reminder {
  const parsed = parseReminderInput(inputText, now);
  const nextCheckin = computeNextCheckinAt(parsed.due_at, [120, 30, 5], now);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const isoNow = now.toISOString();

  return {
    id: createUuid(),
    user_id: userId,
    title: parsed.title,
    raw_transcript: inputText,
    category: parsed.category,
    urgency_tier: parsed.urgency_tier,
    status: 'scheduled',
    due_at: parsed.due_at.toISOString(),
    iana_timezone: tz,
    next_checkin_at: nextCheckin.toISOString(),
    escalation_count: 0,
    max_escalations: 3,
    completed_at: null,
    created_at: isoNow,
    updated_at: isoNow,
  };
}
