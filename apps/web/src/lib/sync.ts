import type { Reminder } from '@remind/shared';
import { supabase } from './supabase';

export async function fetchRemoteReminders(userId: string): Promise<Reminder[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('reminders')
    .select('*')
    .eq('user_id', userId)
    .order('due_at', { ascending: true });

  if (error || !data) return [];
  return data as Reminder[];
}

export async function upsertRemoteReminder(reminder: Reminder): Promise<boolean> {
  if (!supabase) return false;
  const { error } = await supabase.from('reminders').upsert(
    {
      id: reminder.id,
      user_id: reminder.user_id,
      title: reminder.title,
      raw_transcript: reminder.raw_transcript ?? null,
      category: reminder.category,
      urgency_tier: reminder.urgency_tier,
      status: reminder.status,
      due_at: reminder.due_at,
      iana_timezone: reminder.iana_timezone,
      next_checkin_at: reminder.next_checkin_at,
      escalation_count: reminder.escalation_count,
      max_escalations: reminder.max_escalations,
      completed_at: reminder.completed_at ?? null,
      updated_at: reminder.updated_at,
    },
    { onConflict: 'id' }
  );

  return !error;
}

export async function updateRemoteReminderStatus(
  id: string,
  patch: Partial<Pick<Reminder, 'status' | 'due_at' | 'next_checkin_at' | 'completed_at' | 'updated_at'>>
): Promise<boolean> {
  if (!supabase) return false;
  const { error } = await supabase.from('reminders').update(patch).eq('id', id);
  return !error;
}

export function subscribeToReminders(
  userId: string,
  onSync: () => void
): () => void {
  if (!supabase) return () => {};

  const channel = supabase
    .channel(`web-reminders:${userId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'reminders',
        filter: `user_id=eq.${userId}`,
      },
      () => onSync()
    )
    .subscribe();

  return () => {
    void supabase?.removeChannel(channel);
  };
}
