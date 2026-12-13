import AsyncStorage from '@react-native-async-storage/async-storage';
import { createReminderRecord, type Reminder } from '@remind/shared';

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
  return createReminderRecord(inputText, userId);
}
