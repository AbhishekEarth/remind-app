# Remind — Voice-First Accountability App

Android-first + Web synchronized reminder app with instant voice capture, pre-deadline accountability check-ins, and a $0/month backend architecture (Expo + Next.js + Supabase Free + Vercel Hobby).

## Workspace Structure
- `apps/mobile` — Expo SDK 58 Android-first mobile app (`@expo/ui`, Reanimated, `FlashList`, `expo-notifications`, `remind://capture?voice=true`)
- `apps/web` — Next.js App Router web companion + Web Push Service Worker (`public/sw.js`)
- `packages/shared` — Shared Zod schemas, chronological bucketing, and deterministic NLP parser (`chrono-node`)
- `supabase` — Postgres migrations with strict RLS, partial cron index, and `dispatch-reminders` Edge Function

## Setup
1. Copy `apps/mobile/.env.example` → `apps/mobile/.env` and `apps/web/.env.example` → `apps/web/.env`.
2. Apply `supabase/migrations/202612120001_initial_schema.sql` to your Supabase project.
3. Run `npm --workspace=apps/mobile run android` or `npm --workspace=apps/web run dev`.
