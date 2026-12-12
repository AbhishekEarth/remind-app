# PRODUCT.md — Voice-First Accountability Reminder App

## CAPABILITY
- **Target User**: Students and busy individuals managing college quizzes, assignments, and everyday errands across Android phone and laptop web.
- **Capability**: Instant 1-tap/hold voice capture (plus fast inline quick-type fallback for quiet classrooms) that parses natural-language tasks and deadlines, syncs in real time between Android and Web, and runs persistent pre-deadline accountability check-ins (*"Did you finish this?"*) across all active devices until marked done.
- **Outcome Change**: Eliminates silent missed deadlines caused by swiping away single one-off notifications, while keeping capture faster and calmer than multi-pane task managers.

## CONSTRAINTS
- **$0/Month Core Cost**:
  - Hosting & Web API: Vercel Hobby (`$0/mo`).
  - Database, Auth, Realtime & Scheduler: Supabase Free (`$0/mo`, `pg_cron` prevents 7-day inactivity pause).
  - Speech-to-Text: On-device Android `SpeechRecognizer` + browser Web Speech API (`$0/mo`).
  - Deadline Parsing: Deterministic local `chrono-node` + optional Gemini Free Tier fallback with mid-sentence self-correction handling (`$0/mo`).
  - Push Delivery: Expo Push / FCM (Android) + Web Push VAPID (laptop browser) (`$0/mo`).
- **No Paywalls**: Persistent nagging/escalation and cross-device sync are free core capabilities.
- **Platform Priority**: Android-first mobile experience (Jetpack Compose `@expo/ui`, Android notification action buttons, home-screen widget / Quick Tile deep-link) + synced Web app, keeping universal Expo abstractions intact for iOS compatibility.
- **Monorepo Rules**:
  - Native dependencies (`react-native-reanimated`, `react-native-gesture-handler`, `@expo/ui`, `expo-haptics`, `expo-notifications`, `@shopify/flash-list`) MUST be declared directly in `apps/mobile/package.json` for Expo autolinking.
  - `packages/shared` MUST remain pure TypeScript with zero React Native or DOM dependencies.
- **Timezone & Quiet Hours Invariant**:
  - Store `due_at` and `next_checkin_at` in UTC (`timestamptz`) alongside `iana_timezone`.
  - Escalation check-ins respect `quiet_hours_start` / `quiet_hours_end`, except `urgency_tier = 'critical'` (`quiz` / `assignment`) pre-deadline alerts when permitted by user preferences.
- **Offline Queue Invariant**:
  - Captured tasks persist locally first (`AsyncStorage` on Android, `IndexedDB` on Web) and flush idempotently to Supabase on reconnect.

## IMPLEMENTATION CONTRACT
- **Actors**: Authenticated User (multi-device: Android phone + laptop browser), Scheduled Dispatcher (`pg_cron` → Supabase Edge Function).
- **Surfaces**:
  1. `apps/mobile` (Expo SDK 55+/56+ Android-first app + widget deep-link `remind://capture?voice=true`)
  2. `apps/web/(app)` (Next.js minimalist web utility + Web Push service worker `public/sw.js`)
  3. `apps/web/(marketing)` (Isolated public landing page & SEO surface)
  4. `supabase/` (Postgres schema, RLS policies, `pg_cron` job, Edge Function dispatcher)
- **States & Transitions**:
  - `scheduled` → `nudging` (when `next_checkin_at <= now()`, sends cross-device check-in)
  - `nudging` → `snoozed` (user taps `+15m`, `+1h`, or `Tomorrow`)
  - `nudging` | `scheduled` | `snoozed` → `overdue` (when `now() > due_at` and still uncompleted; triggers bounded escalation up to `max_escalations`)
  - Any active state → `completed` (marks `completed_at`, triggers Realtime sync + silent notification dismissal across devices)
- **Data Model (`public` schema with strict RLS)**:
  - `reminders`: `id`, `user_id`, `title`, `category`, `urgency_tier`, `due_at`, `iana_timezone`, `status`, `next_checkin_at`, `escalation_count`, `max_escalations`, `completed_at`, `created_at`, `updated_at`
  - `device_tokens`: `id`, `user_id`, `platform` (`android` | `ios` | `web`), `token_or_subscription`, `device_label`, `last_seen_at`
  - `user_preferences`: `user_id`, `quiet_hours_start`, `quiet_hours_end`, `default_lead_minutes`

## NON-GOALS
- Nested folders, Kanban boards, Pomodoro timers, habit streaks, or team workspaces.
- Paid subscription tiers or paywalls.
- Public Apple App Store release workflows during the Android-first setup phase.
- Embedding heavy Awwwards/3D marketing animations inside the utility capture screen.

## OPEN QUESTIONS
1. **Android Runtime Target**: Will we test on a physical Android phone via Expo Go / USB debugging, or install the Android SDK + AVD locally for `argent-targets` emulator verification? (No local Android SDK was found at `%LOCALAPPDATA%\Android\Sdk`.)
2. **Supabase & Push Credentials**: Ready to connect a Supabase project (via `supabase_mcp`) and configure Web Push VAPID + Android FCM keys when moving into Phase 2.

## HANDOFF
- **Status**: Ready for monorepo scaffolding (`packages/shared`, `supabase/migrations`, `apps/mobile`, `apps/web`) once skill installation completes.
