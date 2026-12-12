import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';

interface DueReminderRow {
  id: string;
  user_id: string;
  title: string;
  category: string;
  urgency_tier: 'critical' | 'normal';
  status: string;
  due_at: string;
  escalation_count: number;
  max_escalations: number;
}

Deno.serve(async () => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const supabase = createClient(supabaseUrl, serviceKey);

  const nowIso = new Date().toISOString();

  const { data: dueReminders, error } = await supabase
    .from('reminders')
    .select('id, user_id, title, category, urgency_tier, status, due_at, escalation_count, max_escalations')
    .in('status', ['scheduled', 'nudging', 'snoozed'])
    .lte('next_checkin_at', nowIso)
    .limit(100);

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }

  const rows = (dueReminders ?? []) as DueReminderRow[];
  let dispatched = 0;

  for (const reminder of rows) {
    const { data: tokens } = await supabase
      .from('device_tokens')
      .select('platform, token_or_subscription')
      .eq('user_id', reminder.user_id);

    const expoTokens = (tokens ?? [])
      .filter((t) => t.platform === 'android' || t.platform === 'ios')
      .map((t) => t.token_or_subscription);

    if (expoTokens.length > 0) {
      await fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          expoTokens.map((to) => ({
            to,
            title: reminder.title,
            body: `Did you finish this ${reminder.category}?`,
            categoryId: 'REMINDER_CHECKIN',
            channelId:
              reminder.urgency_tier === 'critical'
                ? 'accountability-critical'
                : 'accountability-normal',
            data: { reminderId: reminder.id },
          }))
        ),
      });
    }

    const nextEscalation = reminder.escalation_count + 1;
    const isPastDue = new Date(reminder.due_at).getTime() <= Date.now();
    const hasMoreEscalations = nextEscalation < reminder.max_escalations;
    const nextCheckinAt = hasMoreEscalations
      ? new Date(Date.now() + 15 * 60 * 1000).toISOString()
      : null;

    await supabase
      .from('reminders')
      .update({
        status: isPastDue ? 'overdue' : 'nudging',
        escalation_count: nextEscalation,
        next_checkin_at: nextCheckinAt,
        updated_at: nowIso,
      })
      .eq('id', reminder.id);

    dispatched += 1;
  }

  return new Response(JSON.stringify({ dispatched }), {
    headers: { 'Content-Type': 'application/json' },
  });
});
