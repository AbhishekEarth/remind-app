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
  parsedTimeWasExplicit: boolean;
}

const SELF_CORRECTION_MARKERS = /\b(?:actually|wait|no,?\s*make that|make that|or rather|instead|sorry|i mean)\b/gi;
const LEADING_FILLER_RE =
  /^(?:(?:hey|ok(?:ay)?|please|can you|could you)\s+)*(?:(?:remind me(?:\s+(?:to|about|that))?|remember(?:\s+(?:to|that))?|don'?t forget(?:\s+(?:to|that))?|make sure(?:\s+(?:to|that))?|i\s+(?:need|have|got)\s+to|i\s+gotta|i\s+(?:have|got)\s+(?:a|an))\s+)+/i;
const TRAILING_PREP_RE = /(?:\s*[,\-–—]+\s*|\s+\b(?:at|on|by|for|around|before|till|until|due|in|of|to|the|a|an|with|about)\b)+$/i;

function inferCategoryAndUrgency(text: string): {
  category: ReminderCategory;
  urgency_tier: UrgencyTier;
} {
  const lower = text.toLowerCase();
  const forceCritical = /\b(urgent|asap|critical|important|deadline|flight|train|interview)\b/.test(lower);

  if (/\b(quiz|exam|test|midterm|viva|finals|prelim)\b/.test(lower)) {
    return { category: 'quiz', urgency_tier: 'critical' };
  }
  if (/\b(assignment|homework|hw|lab|project|submit|submission|essay|paper|report|practical)\b/.test(lower)) {
    return { category: 'assignment', urgency_tier: 'critical' };
  }
  if (/\b(buy|grocer|grocery|groceries|errand|pick up|pickup|laundry|pay|bill|rent|call|mail|bank|doctor|medicine|recharge)\b/.test(lower)) {
    return { category: 'errand', urgency_tier: forceCritical ? 'critical' : 'normal' };
  }
  return { category: 'other', urgency_tier: forceCritical ? 'critical' : 'normal' };
}

function normalizeSpokenTemporals(text: string, referenceDate: Date): string {
  const isPastSixPm = referenceDate.getHours() >= 18;
  return text
    .replace(/\b(?:a\s+)?half\s+(?:an\s+)?(?:hour|hr)\b/gi, '30 minutes')
    .replace(/\b(?:a\s+)?quarter\s+(?:of\s+)?(?:an\s+)?(?:hour|hr)\b/gi, '15 minutes')
    .replace(/\bin\s+a\s+couple\s+(?:of\s+)?hours\b/gi, 'in 2 hours')
    .replace(/\bin\s+a\s+few\s+min(?:ute)?s\b/gi, 'in 10 minutes')
    .replace(/\bafter\s+(\d+|a|an)\s+(min(?:ute)?s?|hrs?|hours?|days?)\b/gi, 'in $1 $2')
    .replace(/\b(?:eod|end\s+of\s+(?:the\s+)?day)\b/gi, isPastSixPm ? 'tomorrow at 6pm' : 'today at 6pm')
    .replace(/\b(?:eow|end\s+of\s+(?:the\s+)?week)\b/gi, 'Friday at 5pm');
}

function calibrateParsedDate(match: chrono.ParsedResult, referenceDate: Date): Date {
  const dueAt = match.start.date();
  const hourCertain = match.start.isCertain('hour');
  const meridiemCertain = match.start.isCertain('meridiem');
  const dayCertain = match.start.isCertain('day');
  const token = match.text.toLowerCase();

  // Bare hours 1..6 without explicit AM/PM almost never mean 1am-6am for quizzes/errands
  if (
    hourCertain &&
    !meridiemCertain &&
    dueAt.getHours() >= 0 &&
    dueAt.getHours() <= 6 &&
    !/\b(?:am|midnight|early\s+morning|dawn)\b/.test(token)
  ) {
    dueAt.setHours(dueAt.getHours() + 12, dueAt.getMinutes(), 0, 0);
    if (!dayCertain && dueAt.getTime() <= referenceDate.getTime()) {
      dueAt.setDate(dueAt.getDate() + 1);
    }
  }

  // Calibrate implied vague time-of-day phrases when user didn't speak an exact hour
  if (!hourCertain) {
    if (/\bmorning\b/.test(token)) {
      dueAt.setHours(9, 0, 0, 0);
    } else if (/\bafternoon\b/.test(token)) {
      dueAt.setHours(14, 0, 0, 0);
    } else if (/\bevening\b/.test(token)) {
      dueAt.setHours(18, 0, 0, 0);
    } else if (/\b(?:tonight|night)\b/.test(token)) {
      dueAt.setHours(21, 0, 0, 0);
    } else if (!/\bnow\b/.test(token) && dueAt.getDate() !== referenceDate.getDate()) {
      // Future day mentioned without a clock time (e.g., "tomorrow", "Friday") -> 9:00 AM
      dueAt.setHours(9, 0, 0, 0);
    }
  }

  // Never land immediately in the past on "tonight" or implied today tokens
  if (!hourCertain && dueAt.getTime() <= referenceDate.getTime()) {
    dueAt.setTime(referenceDate.getTime() + 30 * 60 * 1000);
  }

  return dueAt;
}

/**
 * Deterministic $0 natural-language reminder parser.
 * Handles casual phrases, bare hours, and mid-sentence self-corrections cleanly.
 */
export function parseReminderInput(
  input: string,
  referenceDate: Date = new Date()
): ParsedReminderDraft {
  const trimmed = input.trim();
  const normalized = normalizeSpokenTemporals(trimmed, referenceDate);
  const results = chrono.parse(normalized, referenceDate, { forwardDate: true });

  const chosenMatch = results.length > 0 ? results[results.length - 1] : null;
  const defaultDue = new Date(referenceDate.getTime() + 60 * 60 * 1000);
  const dueAt = chosenMatch ? calibrateParsedDate(chosenMatch, referenceDate) : defaultDue;

  let cleanedTitle = normalized;
  for (const r of results) {
    cleanedTitle = cleanedTitle.replace(r.text, ' ');
  }
  cleanedTitle = cleanedTitle
    .replace(SELF_CORRECTION_MARKERS, ' ')
    .replace(LEADING_FILLER_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(TRAILING_PREP_RE, '')
    .replace(/^[,.\-:\s]+|[,.\-:\s]+$/g, '')
    .trim();

  if (!cleanedTitle) {
    cleanedTitle = trimmed.replace(LEADING_FILLER_RE, '').trim() || trimmed;
  }

  const { category, urgency_tier } = inferCategoryAndUrgency(trimmed);

  return {
    title: cleanedTitle.slice(0, 280),
    category,
    urgency_tier,
    due_at: dueAt,
    matchedDateText: chosenMatch ? chosenMatch.text : null,
    matchedDateIndex: chosenMatch ? chosenMatch.index : null,
    parsedTimeWasExplicit: chosenMatch !== null,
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
 * Computes all future pre-deadline + due accountability notification timestamps.
 */
export function computeCheckinMilestones(
  dueAt: Date,
  urgencyTier: UrgencyTier,
  now: Date = new Date()
): Date[] {
  const offsets = urgencyTier === 'critical' ? [120, 30, 5, 0] : [30, 5, 0];
  const milestones: Date[] = [];
  for (const mins of offsets) {
    const dt = new Date(dueAt.getTime() - mins * 60 * 1000);
    if (dt.getTime() > now.getTime()) {
      milestones.push(dt);
    }
  }
  return milestones;
}

/**
 * Selects the best speech recognition alternative by combining acoustic confidence
 * with temporal-expression clarity and task-domain relevance.
 */
export function selectBestSpeechTranscript(
  alternatives: ReadonlyArray<{ transcript: string; confidence?: number }>,
  referenceDate: Date = new Date()
): string {
  let bestText = '';
  let bestScore = -1;

  for (let i = 0; i < alternatives.length; i += 1) {
    const candidate = alternatives[i];
    const text = candidate.transcript.trim();
    if (!text) continue;

    const draft = parseReminderInput(text, referenceDate);
    const conf =
      typeof candidate.confidence === 'number' && candidate.confidence >= 0
        ? candidate.confidence
        : Math.max(0.4, 0.85 - i * 0.08);
    const timeBonus = draft.parsedTimeWasExplicit ? 0.35 : 0;
    const domainBonus = draft.category !== 'other' ? 0.15 : 0;
    const score = conf + timeBonus + domainBonus;

    if (score > bestScore) {
      bestScore = score;
      bestText = text;
    }
  }

  return bestText;
}

/**
 * Merges offline local reminders with cloud records without dropping unsynced changes.
 */
export function mergeReminders(
  local: ReadonlyArray<Reminder>,
  remote: ReadonlyArray<Reminder>,
  dirtyIds: Iterable<string> = [],
  userId?: string,
  deletedIds: Iterable<string> = []
): Reminder[] {
  const dirty = new Set(dirtyIds);
  const deleted = new Set(deletedIds);
  const byId = new Map<string, Reminder>();

  for (const item of remote) {
    if (!deleted.has(item.id)) {
      byId.set(item.id, item);
    }
  }

  for (const item of local) {
    if (deleted.has(item.id)) continue;
    const isLocalUnsynced = dirty.has(item.id) || item.user_id === 'local-user';
    const existing = byId.get(item.id);
    if (!existing) {
      if (isLocalUnsynced) {
        byId.set(item.id, userId ? { ...item, user_id: userId } : item);
      }
      continue;
    }

    const localTime = new Date(item.updated_at).getTime();
    const remoteTime = new Date(existing.updated_at).getTime();
    if (isLocalUnsynced && localTime >= remoteTime) {
      byId.set(item.id, userId ? { ...item, user_id: userId } : item);
    }
  }

  return Array.from(byId.values()).sort(
    (a, b) => new Date(a.due_at).getTime() - new Date(b.due_at).getTime()
  );
}

export interface CloudSyncTransport {
  upsertRemoteReminder: (reminder: Reminder) => Promise<boolean>;
  deleteRemoteReminder?: (id: string) => Promise<boolean>;
  fetchRemoteReminders: (
    userId: string
  ) => Promise<{ data: Reminder[] | null; error: string | null }>;
}

/**
 * Shared bidirectional sync orchestrator: flushes dirty offline creates/edits/deletes first,
 * then fetches cloud state and merges safely without dropping offline work.
 */
export async function runBidirectionalSync(
  userId: string,
  localReminders: ReadonlyArray<Reminder>,
  pendingIds: ReadonlyArray<string>,
  transport: CloudSyncTransport,
  deletedIds: ReadonlyArray<string> = []
): Promise<{
  reminders: Reminder[] | null;
  syncedIds: string[];
  syncedDeleteIds: string[];
  error: string | null;
}> {
  const syncedDeleteIds: string[] = [];
  if (transport.deleteRemoteReminder) {
    for (const delId of deletedIds) {
      const ok = await transport.deleteRemoteReminder(delId);
      if (ok) syncedDeleteIds.push(delId);
    }
  }

  const deletedSet = new Set(deletedIds);
  const dirty = new Set(pendingIds);
  const candidates = localReminders.filter(
    (item) => !deletedSet.has(item.id) && (dirty.has(item.id) || item.user_id === 'local-user')
  );

  const syncedIds: string[] = [];
  for (const item of candidates) {
    const owned = item.user_id === userId ? item : { ...item, user_id: userId };
    const ok = await transport.upsertRemoteReminder(owned);
    if (ok) syncedIds.push(item.id);
  }

  const remoteRes = await transport.fetchRemoteReminders(userId);
  if (remoteRes.error || !remoteRes.data) {
    return {
      reminders: null,
      syncedIds,
      syncedDeleteIds,
      error: remoteRes.error ?? 'Unable to sync',
    };
  }

  const remainingDirty = pendingIds.filter((id) => !syncedIds.includes(id));
  const remainingDeleted = deletedIds.filter((id) => !syncedDeleteIds.includes(id));
  return {
    reminders: mergeReminders(localReminders, remoteRes.data, remainingDirty, userId, remainingDeleted),
    syncedIds,
    syncedDeleteIds,
    error: null,
  };
}

/**
 * Re-parses a user edit string onto an existing Reminder while keeping ID, owner, and original time if omitted.
 */
export function applyReminderEdit(
  existing: Reminder,
  editText: string,
  now: Date = new Date()
): Reminder {
  const parsed = parseReminderInput(editText, now);
  const dueAt = parsed.parsedTimeWasExplicit ? parsed.due_at : new Date(existing.due_at);
  const nextCheckin = computeNextCheckinAt(dueAt, [120, 30, 5], now);

  return {
    ...existing,
    title: parsed.title,
    raw_transcript: editText.trim(),
    category: parsed.category,
    urgency_tier: parsed.urgency_tier,
    due_at: dueAt.toISOString(),
    next_checkin_at: nextCheckin.toISOString(),
    status: dueAt.getTime() > now.getTime() ? 'scheduled' : existing.status,
    updated_at: now.toISOString(),
  };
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
