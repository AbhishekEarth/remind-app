import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  computeNextCheckinAt,
  parseReminderInput,
  type Reminder,
} from '@remind/shared';

const STORAGE_KEY = 'remind.tasks.v1';
const PENDING_SYNC_KEY = 'remind.pending_sync.v1';

export async function loadLocalReminders(): Promise<Reminder[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function saveLocalReminders(reminders: Reminder[]): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(reminders));
}

export async function queuePendingSync(reminderId: string): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_SYNC_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    if (!list.includes(reminderId)) {
      list.push(reminderId);
      await AsyncStorage.setItem(PENDING_SYNC_KEY, JSON.stringify(list));
    }
  } catch {
    // Keep UI responsive even if offline queue persistence fails
  }
}

export function buildLocalReminder(inputText: string, userId = 'local-user'): Reminder {
  const now = new Date();
  const parsed = parseReminderInput(inputText, now);
  const nextCheckin = computeNextCheckinAt(parsed.due_at, [120, 30, 5], now);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const isoNow = now.toISOString();

  return {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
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
