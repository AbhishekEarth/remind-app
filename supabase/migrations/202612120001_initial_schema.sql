-- Initial schema for Voice-First Accountability Reminder App
-- Follows Supabase RLS & Postgres indexing best practices

create extension if not exists pgcrypto;

create table if not exists public.user_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  iana_timezone text not null default 'UTC',
  quiet_hours_start time not null default '23:00:00',
  quiet_hours_end time not null default '07:00:00',
  default_lead_minutes integer[] not null default '{120, 30, 5}',
  updated_at timestamptz not null default now()
);

create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 280),
  raw_transcript text,
  category text not null default 'other'
    check (category in ('quiz', 'assignment', 'errand', 'other')),
  urgency_tier text not null default 'normal'
    check (urgency_tier in ('critical', 'normal')),
  status text not null default 'scheduled'
    check (status in ('scheduled', 'nudging', 'snoozed', 'completed', 'overdue')),
  due_at timestamptz not null,
  iana_timezone text not null default 'UTC',
  next_checkin_at timestamptz,
  escalation_count integer not null default 0 check (escalation_count >= 0),
  max_escalations integer not null default 3 check (max_escalations between 1 and 10),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.device_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  platform text not null check (platform in ('android', 'ios', 'web')),
  token_or_subscription text not null,
  device_label text,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, platform, token_or_subscription)
);

-- Indexes for client feed and 60s escalation cron
create index if not exists reminders_user_active_due_idx
  on public.reminders (user_id, due_at)
  where status <> 'completed';

create index if not exists reminders_checkin_queue_idx
  on public.reminders (next_checkin_at)
  where status in ('scheduled', 'nudging', 'snoozed') and next_checkin_at is not null;

create index if not exists device_tokens_user_idx
  on public.device_tokens (user_id);

-- Strict Row-Level Security
alter table public.user_preferences enable row level security;
alter table public.reminders enable row level security;
alter table public.device_tokens enable row level security;

-- user_preferences policies
create policy "user_preferences_select_own"
  on public.user_preferences for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "user_preferences_insert_own"
  on public.user_preferences for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "user_preferences_update_own"
  on public.user_preferences for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- reminders policies
create policy "reminders_select_own"
  on public.reminders for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "reminders_insert_own"
  on public.reminders for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "reminders_update_own"
  on public.reminders for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "reminders_delete_own"
  on public.reminders for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- device_tokens policies
create policy "device_tokens_select_own"
  on public.device_tokens for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "device_tokens_insert_own"
  on public.device_tokens for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "device_tokens_update_own"
  on public.device_tokens for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "device_tokens_delete_own"
  on public.device_tokens for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- Enable Realtime replication for reminders
alter publication supabase_realtime add table public.reminders;
