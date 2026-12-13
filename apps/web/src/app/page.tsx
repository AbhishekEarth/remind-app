'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  spring,
  transition as motionTransition,
  useTempoTransition,
} from '@animate-ui/react/utils/motion';
import { AnimateIcon } from '@animate-ui/react/icons';
import { SlidingNumber } from '@animate-ui/react/primitives/texts/sliding-number';
import { MorphingText } from '@animate-ui/react/primitives/texts/morphing';
import { Drawer } from '@animate-ui/react/primitives/base-ui/drawer';
import { toast } from 'sonner';
import {
  applyReminderEdit,
  createReminderRecord,
  getChronologicalBucket,
  parseReminderInput,
  selectBestSpeechTranscript,
  type ChronologicalBucket,
  type Reminder,
} from '@remind/shared';
import { Mic } from '@/components/animate-ui/icons/mic';
import { Check } from '@/components/animate-ui/icons/check';
import {
  RippleButton,
  RippleButtonRipples,
} from '@/components/animate-ui/components/buttons/ripple';
import { LiquidButton } from '@/components/animate-ui/buttons/liquid';
import { PulsatingButton } from '@/components/ui/pulsating-button';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import {
  deleteRemoteReminder,
  subscribeToReminders,
  syncRemindersBidirectional,
  updateRemoteReminderStatus,
  upsertRemoteReminder,
} from '@/lib/sync';

const STORAGE_KEY = 'remind.web.tasks.v1';
const PENDING_SYNC_KEY = 'remind.web.pending_sync.v1';
const PENDING_DELETE_KEY = 'remind.web.pending_delete.v1';

function readStoredIdList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeStoredIdList(key: string, ids: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    // Ignore storage quota errors
  }
}

function queueStoredId(key: string, id: string): void {
  const existing = readStoredIdList(key);
  if (!existing.includes(id)) {
    writeStoredIdList(key, [...existing, id]);
  }
}

function clearStoredIds(key: string, ids: string[]): void {
  if (ids.length === 0) return;
  const doneSet = new Set(ids);
  writeStoredIdList(key, readStoredIdList(key).filter((id) => !doneSet.has(id)));
}

const queuePendingWebId = (id: string) => queueStoredId(PENDING_SYNC_KEY, id);
const clearPendingWebIds = (ids: string[]) => clearStoredIds(PENDING_SYNC_KEY, ids);

const BUCKET_ACCENTS: Record<ChronologicalBucket, string> = {
  OVERDUE: 'bg-red-500',
  TODAY: 'bg-amber-500',
  TOMORROW: 'bg-blue-500',
  LATER: 'bg-violet-500',
};

const dayTimeFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

export default function UtilityAppPage() {
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const remindersRef = useRef<Reminder[]>([]);
  const [draft, setDraft] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);

  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'password' | 'otp'>('password');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpRequested, setOtpRequested] = useState(false);
  const [showResendConfirm, setShowResendConfirm] = useState(false);
  const [authMessage, setAuthMessage] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');

  const moveTransition = useTempoTransition(spring.reflow);
  const fadeTransition = useTempoTransition(motionTransition.fade);

  const loadLocal = useCallback(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          remindersRef.current = parsed;
          setReminders(parsed);
        }
      }
    } catch {
      // Ignore corrupt local state
    }
  }, []);

  const persistLocal = useCallback((next: Reminder[]) => {
    remindersRef.current = next;
    setReminders(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const syncFromCloud = useCallback(
    async (uid: string) => {
      const pendingIds = readStoredIdList(PENDING_SYNC_KEY);
      const deletedIds = readStoredIdList(PENDING_DELETE_KEY);
      const res = await syncRemindersBidirectional(
        uid,
        remindersRef.current,
        pendingIds,
        deletedIds
      );
      if (res.syncedIds.length > 0) {
        clearPendingWebIds(res.syncedIds);
      }
      if (res.syncedDeleteIds.length > 0) {
        clearStoredIds(PENDING_DELETE_KEY, res.syncedDeleteIds);
      }
      if (res.reminders) {
        persistLocal(res.reminders);
      }
    },
    [persistLocal]
  );

  useEffect(() => {
    loadLocal();
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/sw.js');
    }
    if (!supabase) return;

    void supabase.auth.getSession().then(({ data }) => {
      const user = data.session?.user ?? null;
      setUserId(user?.id ?? null);
      setUserEmail(user?.email ?? null);
      if (user?.id) void syncFromCloud(user.id);
    });

    const { data: authSub } = supabase.auth.onAuthStateChange((_event, session) => {
      const user = session?.user ?? null;
      setUserId(user?.id ?? null);
      setUserEmail(user?.email ?? null);
      if (user?.id) void syncFromCloud(user.id);
    });

    return () => {
      authSub.subscription.unsubscribe();
    };
  }, [loadLocal, syncFromCloud]);

  useEffect(() => {
    if (!userId) return;
    const unsub = subscribeToReminders(userId, () => {
      void syncFromCloud(userId);
    });
    const onOnline = () => void syncFromCloud(userId);
    window.addEventListener('online', onOnline);
    return () => {
      unsub();
      window.removeEventListener('online', onOnline);
    };
  }, [syncFromCloud, userId]);

  const addFromInput = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text) return;

      const item = createReminderRecord(text, userId ?? 'local-user');

      persistLocal([item, ...remindersRef.current]);
      queuePendingWebId(item.id);
      setDraft('');
      toast.success(`Scheduled: ${item.title}`);

      if (userId) {
        const ok = await upsertRemoteReminder(item);
        if (ok) clearPendingWebIds([item.id]);
      }
    },
    [persistLocal, userId]
  );

  const toggleVoiceCapture = useCallback(() => {
    const SpeechRecognition =
      (
        window as unknown as {
          SpeechRecognition?: new () => any;
          webkitSpeechRecognition?: new () => any;
        }
      ).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => any })
        .webkitSpeechRecognition;

    if (!SpeechRecognition) {
      toast.error('Web Speech API not supported in this browser — type below instead.');
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = navigator.language?.startsWith('en') ? navigator.language : 'en-US';
    recognition.interimResults = true;
    recognition.maxAlternatives = 3;
    recognition.onstart = () => setIsListening(true);
    recognition.onend = () => setIsListening(false);
    recognition.onresult = (event: any) => {
      const firstResult = event.results?.[0];
      if (!firstResult) return;
      const alts: { transcript: string; confidence?: number }[] = [];
      for (let i = 0; i < firstResult.length; i += 1) {
        alts.push(firstResult[i]);
      }
      const best = selectBestSpeechTranscript(alts);
      if (!best) return;
      if (!firstResult.isFinal) {
        setDraft(best);
        return;
      }

      const parsed = parseReminderInput(best);
      if (parsed.parsedTimeWasExplicit) {
        setDraft(best);
        void addFromInput(best);
      } else {
        setDraft(parsed.title || best);
        toast('Added draft — type a time (e.g. tomorrow 10am) or click Add');
      }
    };
    recognition.start();
  }, [addFromInput]);

  const markDone = useCallback(
    async (id: string) => {
      const nowIso = new Date().toISOString();
      const next = remindersRef.current.map((r) =>
        r.id === id
          ? { ...r, status: 'completed' as const, completed_at: nowIso, updated_at: nowIso }
          : r
      );
      persistLocal(next);
      queuePendingWebId(id);
      setSelectedId(null);
      toast('Marked done');

      if (userId) {
        const ok = await updateRemoteReminderStatus(id, {
          status: 'completed',
          completed_at: nowIso,
          updated_at: nowIso,
        });
        if (ok) clearPendingWebIds([id]);
      }
    },
    [persistLocal, userId]
  );

  const snoozeReminder = useCallback(
    async (id: string, minutes: number) => {
      const targetIso = new Date(Date.now() + minutes * 60 * 1000).toISOString();
      const nowIso = new Date().toISOString();
      const next = remindersRef.current.map((r) =>
        r.id === id
          ? {
              ...r,
              status: 'snoozed' as const,
              due_at: targetIso,
              next_checkin_at: targetIso,
              updated_at: nowIso,
            }
          : r
      );
      persistLocal(next);
      queuePendingWebId(id);
      setSelectedId(null);
      toast(`Snoozed +${minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`}`);

      if (userId) {
        const ok = await updateRemoteReminderStatus(id, {
          status: 'snoozed',
          due_at: targetIso,
          next_checkin_at: targetIso,
          updated_at: nowIso,
        });
        if (ok) clearPendingWebIds([id]);
      }
    },
    [persistLocal, userId]
  );

  const saveEdit = useCallback(async () => {
    if (!selectedId || !editDraft.trim()) return;
    let edited: Reminder | null = null;
    const next = remindersRef.current.map((r) => {
      if (r.id !== selectedId) return r;
      edited = applyReminderEdit(r, editDraft.trim());
      return edited;
    });
    if (!edited) return;

    persistLocal(next);
    queuePendingWebId(selectedId);
    setSelectedId(null);
    toast.success('Updated reminder');

    if (userId) {
      const ok = await upsertRemoteReminder(edited);
      if (ok) clearPendingWebIds([selectedId]);
    }
  }, [editDraft, persistLocal, selectedId, userId]);

  const deleteReminder = useCallback(
    async (id: string) => {
      persistLocal(remindersRef.current.filter((r) => r.id !== id));
      queueStoredId(PENDING_DELETE_KEY, id);
      clearPendingWebIds([id]);
      setSelectedId(null);
      toast('Deleted reminder');

      if (userId) {
        const ok = await deleteRemoteReminder(id);
        if (ok) clearStoredIds(PENDING_DELETE_KEY, [id]);
      }
    },
    [persistLocal, userId]
  );

  const handleAuthSubmit = useCallback(
    async (mode: 'signin' | 'signup') => {
      if (!supabase || !authEmail.trim() || authPassword.length < 6) {
        setAuthMessage('Enter a valid email and 6+ character password.');
        return;
      }
      setAuthBusy(true);
      setShowResendConfirm(false);
      setAuthMessage(null);
      try {
        const result =
          mode === 'signin'
            ? await supabase.auth.signInWithPassword({
                email: authEmail.trim(),
                password: authPassword,
              })
            : await supabase.auth.signUp({
                email: authEmail.trim(),
                password: authPassword,
              });

        if (result.error) {
          const unconfirmed = /confirm/i.test(result.error.message);
          setShowResendConfirm(unconfirmed);
          setAuthMessage(result.error.message);
          toast.error(result.error.message);
          return;
        }

        if (mode === 'signup' && !result.data.session) {
          setShowResendConfirm(true);
          setAuthMessage(
            `Confirmation needed for ${authEmail.trim()}. Check your inbox (or disable Confirm Email in Supabase Auth), then tap Sign In.`
          );
          return;
        }

        toast.success('Synced across devices');
        setAuthMessage(null);
        setAuthOpen(false);
      } finally {
        setAuthBusy(false);
      }
    },
    [authEmail, authPassword]
  );

  const handleWebOtpSend = useCallback(async () => {
    if (!supabase || !authEmail.trim()) {
      setAuthMessage('Enter your email address first.');
      return;
    }
    setAuthBusy(true);
    try {
      const { error } = await supabase.auth.signInWithOtp({ email: authEmail.trim() });
      if (error) {
        setAuthMessage(error.message);
        toast.error(error.message);
      } else {
        setOtpRequested(true);
        setAuthMessage(`Sent a code/link to ${authEmail.trim()}.`);
      }
    } finally {
      setAuthBusy(false);
    }
  }, [authEmail]);

  const handleWebOtpVerify = useCallback(async () => {
    if (!supabase || !authEmail.trim() || otpCode.trim().length < 6) {
      setAuthMessage('Enter the 6-digit code from your email.');
      return;
    }
    setAuthBusy(true);
    try {
      const { error } = await supabase.auth.verifyOtp({
        email: authEmail.trim(),
        token: otpCode.trim(),
        type: 'email',
      });
      if (error) {
        setAuthMessage(error.message);
      } else {
        setOtpRequested(false);
        setOtpCode('');
        setAuthMessage(null);
        setAuthOpen(false);
      }
    } finally {
      setAuthBusy(false);
    }
  }, [authEmail, otpCode]);

  const handleWebResendConfirm = useCallback(async () => {
    if (!supabase || !authEmail.trim()) return;
    setAuthBusy(true);
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: authEmail.trim(),
      });
      setAuthMessage(
        error ? error.message : `Confirmation email re-sent to ${authEmail.trim()}.`
      );
    } finally {
      setAuthBusy(false);
    }
  }, [authEmail]);

  const activeReminders = useMemo(
    () =>
      reminders
        .filter((r) => r.status !== 'completed')
        .sort((a, b) => new Date(a.due_at).getTime() - new Date(b.due_at).getTime()),
    [reminders]
  );

  const liveParsed = useMemo(() => (draft.trim() ? parseReminderInput(draft) : null), [draft]);
  const selectedReminder = useMemo(
    () => activeReminders.find((r) => r.id === selectedId) ?? null,
    [activeReminders, selectedId]
  );

  useEffect(() => {
    setEditDraft(selectedReminder?.title ?? '');
  }, [selectedReminder?.id, selectedReminder?.title]);

  return (
    <main className="mx-auto flex min-h-[100dvh] max-w-xl flex-col px-4 py-6">
      <header className="flex items-center justify-between pb-6">
        <div className="flex items-baseline gap-3">
          <h1 className="text-2xl font-bold tracking-tight">Remind</h1>
          <span className="inline-flex items-center gap-1 text-sm text-[var(--muted-text)] tabular-nums">
            <SlidingNumber number={activeReminders.length} /> active
          </span>
        </div>

        {isSupabaseConfigured ? (
          <LiquidButton
            onClick={() => setAuthOpen(true)}
            className="h-8 rounded-full px-3 text-xs font-medium text-[var(--fg)] [--liquid-button-background-color:var(--surface)] [--liquid-button-color:var(--accent)]"
          >
            <span
              className={`h-2 w-2 rounded-full ${userId ? 'bg-emerald-500' : 'bg-amber-500'}`}
            />
            {userEmail ? userEmail.split('@')[0] : 'Sync'}
          </LiquidButton>
        ) : null}
      </header>

      <section className="flex flex-col items-center gap-4 pb-8">
        {isListening ? (
          <PulsatingButton
            type="button"
            variant="ripple"
            pulseColor="rgba(37, 99, 235, 0.55)"
            distance="18px"
            onClick={toggleVoiceCapture}
            className="h-40 w-40 rounded-full bg-[var(--accent)] text-white shadow-none"
          >
            <span className="flex flex-col items-center gap-2">
              <AnimateIcon animate="wiggle" loop>
                <Mic size={28} />
              </AnimateIcon>
              <MorphingText text="Listening..." className="text-sm font-semibold" />
            </span>
          </PulsatingButton>
        ) : (
          <RippleButton
            type="button"
            onClick={toggleVoiceCapture}
            className="h-40 w-40 rounded-full bg-[var(--fg)] text-[var(--bg)] hover:bg-[var(--fg)]/90"
          >
            <span className="flex flex-col items-center gap-2">
              <AnimateIcon animateOnHover>
                <Mic size={28} />
              </AnimateIcon>
              <MorphingText text="Tap to Speak" className="text-sm font-semibold" />
            </span>
            <RippleButtonRipples />
          </RippleButton>
        )}

        <form
          className="flex w-full items-center gap-2 rounded-2xl bg-[var(--surface)] px-4 py-2"
          onSubmit={(e) => {
            e.preventDefault();
            void addFromInput(draft);
          }}
        >
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Type a quiz, assignment, or errand..."
            className="flex-1 bg-transparent py-2 text-base outline-none placeholder:text-[var(--muted-text)]"
          />
          {draft.trim() ? (
            <LiquidButton
              type="submit"
              className="h-8 rounded-xl px-4 text-xs font-semibold text-[var(--fg)] [--liquid-button-background-color:var(--bg)] [--liquid-button-color:var(--accent)]"
            >
              Add
            </LiquidButton>
          ) : null}
        </form>

        {liveParsed ? (
          <p className="w-full px-1 text-xs font-semibold text-[var(--accent)]">
            {liveParsed.parsedTimeWasExplicit
              ? `${liveParsed.title} · ${liveParsed.category} · ${dayTimeFormatter.format(liveParsed.due_at)}`
              : `${liveParsed.title} · ${liveParsed.category} · +1h default (${dayTimeFormatter.format(liveParsed.due_at)})`}
          </p>
        ) : null}
      </section>

      <section className="flex flex-1 flex-col gap-2">
        <h2 className="px-1 text-xs font-semibold tracking-wider text-[var(--muted-text)] uppercase">
          Up Next
        </h2>
        {activeReminders.length === 0 ? (
          <p className="py-10 text-center text-sm text-[var(--muted-text)]">
            Speak or type a reminder above. Syncs live between Android and Web.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            <AnimatePresence mode="popLayout" initial={false}>
              {activeReminders.map((item) => {
                const bucket = getChronologicalBucket(item.due_at);
                return (
                  <motion.li
                    key={item.id}
                    layout="position"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{
                      opacity: 1,
                      y: 0,
                      transition: { ...moveTransition, opacity: fadeTransition },
                    }}
                    exit={{ opacity: 0, scale: 0.96, transition: fadeTransition }}
                    transition={moveTransition}
                    className="flex items-center overflow-hidden rounded-2xl bg-[var(--surface)] pr-4"
                  >
                    <span className={`w-1 self-stretch ${BUCKET_ACCENTS[bucket]}`} />
                    <button
                      type="button"
                      onClick={() => void markDone(item.id)}
                      aria-label={`Mark ${item.title} as done`}
                      className="group mx-3 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 border-[var(--muted-text)] text-transparent transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    >
                      <AnimateIcon animateOnHover>
                        <Check size={13} />
                      </AnimateIcon>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      className="min-w-0 flex-1 py-3 text-left"
                    >
                      <p className="truncate text-sm font-medium">{item.title}</p>
                      <p className="text-xs text-[var(--muted-text)] capitalize">
                        {item.category}
                        {item.status === 'nudging' ? ' · Check-in' : ''}
                      </p>
                    </button>
                    <span
                      className={`ml-3 shrink-0 text-xs font-semibold tabular-nums ${
                        bucket === 'OVERDUE' ? 'text-red-500' : 'text-[var(--muted-text)]'
                      }`}
                    >
                      {dayTimeFormatter.format(new Date(item.due_at))}
                    </span>
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ul>
        )}
      </section>

      {/* Quick-Snooze / Action Drawer via Animate UI Base UI Drawer */}
      <Drawer.Root
        open={selectedReminder !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null);
        }}
      >
        <Drawer.Portal>
          <Drawer.Backdrop className="fixed inset-0 z-40 bg-black/40" />
          <Drawer.Viewport className="fixed inset-x-0 bottom-0 z-50 flex justify-center p-4">
            <Drawer.Popup className="w-full max-w-md rounded-3xl bg-[var(--bg)] p-5 shadow-2xl ring-1 ring-black/10 dark:ring-white/10">
              <div aria-hidden="true" className="mx-auto mb-4 h-1 w-10 rounded-full bg-[var(--muted-text)]/40" />
              <Drawer.Title className="text-base font-semibold">
                {selectedReminder?.title ?? ''}
              </Drawer.Title>
              <Drawer.Description className="mt-1 text-xs text-[var(--muted-text)]">
                Edit, mark done, push the check-in, or delete.
              </Drawer.Description>
              <div className="mt-3 flex gap-2">
                <input
                  value={editDraft}
                  onChange={(e) => setEditDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void saveEdit();
                  }}
                  placeholder="Edit title or add time..."
                  className="flex-1 rounded-xl bg-[var(--surface)] px-3 py-2 text-sm outline-none"
                />
                <RippleButton
                  variant="outline"
                  onClick={() => void saveEdit()}
                  className="shrink-0"
                >
                  Save
                  <RippleButtonRipples />
                </RippleButton>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2">
                <RippleButton
                  onClick={() => selectedReminder && void markDone(selectedReminder.id)}
                  className="col-span-2 bg-[var(--accent)] text-white"
                >
                  Mark Done
                  <RippleButtonRipples />
                </RippleButton>
                <RippleButton
                  variant="outline"
                  onClick={() => selectedReminder && void snoozeReminder(selectedReminder.id, 15)}
                >
                  +15 min
                  <RippleButtonRipples />
                </RippleButton>
                <RippleButton
                  variant="outline"
                  onClick={() => selectedReminder && void snoozeReminder(selectedReminder.id, 60)}
                >
                  +1 hour
                  <RippleButtonRipples />
                </RippleButton>
                <button
                  type="button"
                  onClick={() => selectedReminder && void deleteReminder(selectedReminder.id)}
                  className="col-span-2 pt-2 text-xs font-semibold text-red-500"
                >
                  Delete Reminder
                </button>
              </div>
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.Root>

      {/* Cross-Device Account Sync Drawer */}
      <Drawer.Root open={authOpen} onOpenChange={setAuthOpen}>
        <Drawer.Portal>
          <Drawer.Backdrop className="fixed inset-0 z-40 bg-black/40" />
          <Drawer.Viewport className="fixed inset-x-0 bottom-0 z-50 flex justify-center p-4">
            <Drawer.Popup className="w-full max-w-md rounded-3xl bg-[var(--bg)] p-5 shadow-2xl ring-1 ring-black/10 dark:ring-white/10">
              <div aria-hidden="true" className="mx-auto mb-4 h-1 w-10 rounded-full bg-[var(--muted-text)]/40" />
              <Drawer.Title className="text-base font-semibold">
                {userId ? 'Cross-Device Sync Active' : 'Connect Android & Laptop'}
              </Drawer.Title>
              <Drawer.Description className="mt-1 text-xs text-[var(--muted-text)]">
                {userEmail
                  ? `Signed in as ${userEmail}. Reminders sync live with your phone.`
                  : 'Use the same email and password on Android and Web.'}
              </Drawer.Description>
              {userId ? (
                <div className="mt-4 flex justify-end gap-2">
                  <RippleButton
                    variant="outline"
                    onClick={() => void syncFromCloud(userId)}
                  >
                    Sync Now
                    <RippleButtonRipples />
                  </RippleButton>
                  <RippleButton
                    variant="outline"
                    onClick={() => {
                      void supabase?.auth.signOut();
                      setAuthOpen(false);
                    }}
                  >
                    Sign Out
                    <RippleButtonRipples />
                  </RippleButton>
                </div>
              ) : (
                <div className="mt-4 flex flex-col gap-3">
                  <div className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--surface)] p-1 text-xs font-semibold">
                    <button
                      type="button"
                      onClick={() => {
                        setAuthMode('password');
                        setAuthMessage(null);
                      }}
                      className={`rounded-lg py-1.5 ${
                        authMode === 'password'
                          ? 'bg-[var(--accent)] text-white'
                          : 'text-[var(--muted-text)]'
                      }`}
                    >
                      Password
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAuthMode('otp');
                        setAuthMessage(null);
                      }}
                      className={`rounded-lg py-1.5 ${
                        authMode === 'otp'
                          ? 'bg-[var(--accent)] text-white'
                          : 'text-[var(--muted-text)]'
                      }`}
                    >
                      Email Code
                    </button>
                  </div>
                  <input
                    type="email"
                    value={authEmail}
                    onChange={(e) => setAuthEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="rounded-xl bg-[var(--surface)] px-3 py-2 text-base outline-none"
                  />
                  {authMode === 'password' ? (
                    <input
                      type="password"
                      value={authPassword}
                      onChange={(e) => setAuthPassword(e.target.value)}
                      placeholder="Password (6+ chars)"
                      className="rounded-xl bg-[var(--surface)] px-3 py-2 text-base outline-none"
                    />
                  ) : otpRequested ? (
                    <input
                      type="text"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="6-digit code from email"
                      className="rounded-xl bg-[var(--surface)] px-3 py-2 text-base outline-none"
                    />
                  ) : null}
                  {authMessage ? (
                    <p className="text-xs text-amber-500">{authMessage}</p>
                  ) : null}
                  {authMode === 'password' ? (
                    <div className="grid grid-cols-2 gap-2">
                      <RippleButton
                        disabled={authBusy}
                        onClick={() => void handleAuthSubmit('signin')}
                        className="bg-[var(--accent)] text-white"
                      >
                        Sign In
                        <RippleButtonRipples />
                      </RippleButton>
                      <RippleButton
                        variant="outline"
                        disabled={authBusy}
                        onClick={() => void handleAuthSubmit('signup')}
                      >
                        Create Account
                        <RippleButtonRipples />
                      </RippleButton>
                      {showResendConfirm ? (
                        <button
                          type="button"
                          disabled={authBusy}
                          onClick={() => void handleWebResendConfirm()}
                          className="col-span-2 pt-1 text-xs font-semibold text-[var(--accent)]"
                        >
                          Resend Confirmation Email
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <RippleButton
                        variant={otpRequested ? 'outline' : 'default'}
                        disabled={authBusy}
                        onClick={() => void handleWebOtpSend()}
                        className={otpRequested ? '' : 'col-span-2 bg-[var(--accent)] text-white'}
                      >
                        {otpRequested ? 'Resend Code' : 'Send Login Code'}
                        <RippleButtonRipples />
                      </RippleButton>
                      {otpRequested ? (
                        <RippleButton
                          disabled={authBusy}
                          onClick={() => void handleWebOtpVerify()}
                          className="bg-[var(--accent)] text-white"
                        >
                          Verify Code
                          <RippleButtonRipples />
                        </RippleButton>
                      ) : null}
                    </div>
                  )}
                </div>
              )}
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.Root>
    </main>
  );
}
