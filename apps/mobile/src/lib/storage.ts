import AsyncStorage from '@react-native-async-storage/async-storage';
import { createReminderRecord, type Reminder } from '@remind/shared';

const STORAGE_KEY = 'remind.tasks.v1';
const PENDING_SYNC_KEY = 'remind.pending_sync.v1';
const PENDING_DELETE_KEY = 'remind.pending_delete.v1';
const NOTIF_MAP_KEY = 'remind.notif_ids.v1';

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
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(reminders));
  } catch {
    // Keep UI responsive even if local storage write hits capacity
  }
}

export async function loadPendingSyncIds(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_SYNC_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function queuePendingSync(reminderId: string): Promise<void> {
  try {
    const list = await loadPendingSyncIds();
    if (!list.includes(reminderId)) {
      list.push(reminderId);
      await AsyncStorage.setItem(PENDING_SYNC_KEY, JSON.stringify(list));
    }
  } catch {
    // Keep UI responsive even if offline queue persistence fails
  }
}

export async function clearPendingSyncIds(syncedIds: ReadonlyArray<string>): Promise<void> {
  if (syncedIds.length === 0) return;
  try {
    const removeSet = new Set(syncedIds);
    const remaining = (await loadPendingSyncIds()).filter((id) => !removeSet.has(id));
    await AsyncStorage.setItem(PENDING_SYNC_KEY, JSON.stringify(remaining));
  } catch {
    // Ignore storage cleanup error
  }
}

export async function loadPendingDeleteIds(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_DELETE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function queuePendingDelete(reminderId: string): Promise<void> {
  try {
    const list = await loadPendingDeleteIds();
    if (!list.includes(reminderId)) {
      list.push(reminderId);
      await AsyncStorage.setItem(PENDING_DELETE_KEY, JSON.stringify(list));
    }
    await clearPendingSyncIds([reminderId]);
  } catch {
    // Ignore storage error
  }
}

export async function clearPendingDeleteIds(deletedIds: ReadonlyArray<string>): Promise<void> {
  if (deletedIds.length === 0) return;
  try {
    const removeSet = new Set(deletedIds);
    const remaining = (await loadPendingDeleteIds()).filter((id) => !removeSet.has(id));
    await AsyncStorage.setItem(PENDING_DELETE_KEY, JSON.stringify(remaining));
  } catch {
    // Ignore storage cleanup error
  }
}

export async function loadNotificationMap(): Promise<Record<string, string[]>> {
  try {
    const raw = await AsyncStorage.getItem(NOTIF_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string[]>) : {};
  } catch {
    return {};
  }
}

export async function saveNotificationIds(reminderId: string, notifIds: string[]): Promise<void> {
  try {
    const map = await loadNotificationMap();
    if (notifIds.length === 0) {
      delete map[reminderId];
    } else {
      map[reminderId] = notifIds;
    }
    await AsyncStorage.setItem(NOTIF_MAP_KEY, JSON.stringify(map));
  } catch {
    // Ignore notification mapping persistence error
  }
}

export function buildLocalReminder(inputText: string, userId = 'local-user'): Reminder {
  return createReminderRecord(inputText, userId);
}
