import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  View,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import * as Haptics from 'expo-haptics';
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition';
import {
  applyReminderEdit,
  computeCheckinMilestones,
  getChronologicalBucket,
  parseReminderInput,
  selectBestSpeechTranscript,
  type ChronologicalBucket,
  type Reminder,
} from '@remind/shared';
import { ReminderRow } from '../src/components/ReminderRow';
import { VoiceListenButton } from '../src/components/VoiceListenButton';
import {
  buildLocalReminder,
  clearPendingDeleteIds,
  clearPendingSyncIds,
  loadLocalReminders,
  loadNotificationMap,
  loadPendingDeleteIds,
  loadPendingSyncIds,
  queuePendingDelete,
  queuePendingSync,
  saveLocalReminders,
  saveNotificationIds,
} from '../src/lib/storage';
import { isSupabaseConfigured, supabase } from '../src/lib/supabase';
import {
  deleteRemoteReminder,
  subscribeToReminders,
  syncRemindersBidirectional,
  updateRemoteReminderStatus,
  upsertDeviceToken,
  upsertRemoteReminder,
} from '../src/lib/sync';

const SPEECH_CONTEXT_TERMS = [
  'quiz',
  'assignment',
  'homework',
  'errand',
  'midterm',
  'viva',
  'lab',
  'submit',
  'tomorrow',
  'tonight',
  'evening',
  'actually',
  'make that',
  'remind me',
];

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
});

const dayTimeFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

function formatDueLabel(iso: string, bucket: ChronologicalBucket): string {
  const date = new Date(iso);
  if (bucket === 'TODAY' || bucket === 'TOMORROW') {
    return timeFormatter.format(date);
  }
  return dayTimeFormatter.format(date);
}

function getPreferredLocale(): string {
  const resolved = Intl.DateTimeFormat().resolvedOptions().locale;
  if (resolved && resolved.startsWith('en')) {
    return resolved;
  }
  return 'en-US';
}

async function cancelReminderNotifications(reminderId: string): Promise<void> {
  const map = await loadNotificationMap();
  const ids = map[reminderId] ?? [];
  for (const nid of ids) {
    try {
      await Notifications.cancelScheduledNotificationAsync(nid);
    } catch {
      // Ignore already fired or missing notification IDs
    }
  }
  if (ids.length > 0) {
    await saveNotificationIds(reminderId, []);
  }
}

async function scheduleLocalCheckinMilestones(reminder: Reminder): Promise<void> {
  await cancelReminderNotifications(reminder.id);
  if (reminder.status === 'completed') return;

  const milestones = computeCheckinMilestones(
    new Date(reminder.due_at),
    reminder.urgency_tier,
    new Date()
  );
  if (milestones.length === 0) return;

  const scheduledIds: string[] = [];
  for (let i = 0; i < milestones.length; i += 1) {
    const triggerDate = milestones[i];
    const isFinalDeadline = i === milestones.length - 1;
    try {
      const id = await Notifications.scheduleNotificationAsync({
        content: {
          title: reminder.title,
          body: isFinalDeadline
            ? `Due now — mark ${reminder.category} done or snooze`
            : `Upcoming ${reminder.category} — did you finish this yet?`,
          categoryIdentifier: 'REMINDER_CHECKIN',
          data: { reminderId: reminder.id },
          sound: true,
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: triggerDate,
          channelId:
            reminder.urgency_tier === 'critical'
              ? 'accountability-critical'
              : 'accountability-normal',
        },
      });
      scheduledIds.push(id);
    } catch {
      // Continue scheduling remaining milestones
    }
  }

  if (scheduledIds.length > 0) {
    await saveNotificationIds(reminder.id, scheduledIds);
  }
}

export default function HomeScreen() {
  const isDark = useColorScheme() === 'dark';
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const remindersRef = useRef<Reminder[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [draftText, setDraftText] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [voiceHint, setVoiceHint] = useState<string | null>(null);
  const [offerOfflineVoiceDownload, setOfferOfflineVoiceDownload] = useState(false);
  const retriedOfflineSpeechRef = useRef(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');

  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [authSheetOpen, setAuthSheetOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'password' | 'otp'>('password');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpRequested, setOtpRequested] = useState(false);
  const [showResendConfirm, setShowResendConfirm] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authStatus, setAuthStatus] = useState<{
    tone: 'error' | 'info' | 'success';
    text: string;
  } | null>(null);
  const [syncBadgeLabel, setSyncBadgeLabel] = useState<string | null>(null);
  const syncingRef = useRef(false);

  const updateRemindersState = useCallback((next: Reminder[]) => {
    remindersRef.current = next;
    setReminders(next);
    void saveLocalReminders(next);
  }, []);

  const refreshPendingCount = useCallback(async () => {
    const [pending, deletes] = await Promise.all([
      loadPendingSyncIds(),
      loadPendingDeleteIds(),
    ]);
    setPendingCount(pending.length + deletes.length);
  }, []);

  const syncFromCloud = useCallback(
    async (uid: string) => {
      if (syncingRef.current) return;
      syncingRef.current = true;
      try {
        const [pendingIds, deletedIds] = await Promise.all([
          loadPendingSyncIds(),
          loadPendingDeleteIds(),
        ]);
        const localCurrent = remindersRef.current;
        const result = await syncRemindersBidirectional(
          uid,
          localCurrent,
          pendingIds,
          deletedIds
        );

        if (result.syncedIds.length > 0) {
          await clearPendingSyncIds(result.syncedIds);
        }
        if (result.syncedDeleteIds.length > 0) {
          await clearPendingDeleteIds(result.syncedDeleteIds);
        }

        if (result.reminders) {
          updateRemindersState(result.reminders);
          setSyncBadgeLabel('Synced');
          const notifMap = await loadNotificationMap();
          for (const item of result.reminders) {
            if (item.status !== 'completed' && !(notifMap[item.id]?.length)) {
              await scheduleLocalCheckinMilestones(item);
            }
          }
        } else if (result.error) {
          setSyncBadgeLabel('Offline');
        }
        await refreshPendingCount();
      } finally {
        syncingRef.current = false;
      }
    },
    [refreshPendingCount, updateRemindersState]
  );

  useEffect(() => {
    void loadLocalReminders().then((local) => {
      remindersRef.current = local;
      setReminders(local);
      if (supabase) {
        void supabase.auth.getSession().then(({ data }) => {
          const user = data.session?.user ?? null;
          setUserId(user?.id ?? null);
          setUserEmail(user?.email ?? null);
          if (user?.id) void syncFromCloud(user.id);
        });
      }
    });
    void refreshPendingCount();

    if (!supabase) return;
    const { data: authSub } = supabase.auth.onAuthStateChange((_event, session) => {
      const user = session?.user ?? null;
      setUserId(user?.id ?? null);
      setUserEmail(user?.email ?? null);
      if (user?.id) void syncFromCloud(user.id);
    });

    return () => {
      authSub.subscription.unsubscribe();
    };
  }, [refreshPendingCount, syncFromCloud]);

  useEffect(() => {
    if (!userId) return;
    const unsubscribe = subscribeToReminders(userId, () => {
      void syncFromCloud(userId);
    });

    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void syncFromCloud(userId);
      }
    });

    void Notifications.getPermissionsAsync().then(async (perm) => {
      let granted = perm.status === 'granted';
      if (!granted) {
        const req = await Notifications.requestPermissionsAsync();
        granted = req.status === 'granted';
      }
      if (!granted) return;
      try {
        const tokenData = await Notifications.getDevicePushTokenAsync();
        if (typeof tokenData.data === 'string') {
          await upsertDeviceToken(
            userId,
            Platform.OS === 'ios' ? 'ios' : 'android',
            tokenData.data,
            Platform.OS === 'android' ? 'Android Phone' : 'iPhone'
          );
        }
      } catch {
        // Local notifications still run offline without remote push token
      }
    });

    return () => {
      unsubscribe();
      appSub.remove();
    };
  }, [syncFromCloud, userId]);

  const addReminderFromText = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;

      const newReminder = buildLocalReminder(clean, userId ?? 'local-user');
      const next = [newReminder, ...remindersRef.current];
      updateRemindersState(next);
      await queuePendingSync(newReminder.id);
      await refreshPendingCount();
      await scheduleLocalCheckinMilestones(newReminder);
      setDraftText('');
      setVoiceHint(null);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

      if (userId) {
        const ok = await upsertRemoteReminder(newReminder);
        if (ok) {
          await clearPendingSyncIds([newReminder.id]);
          await refreshPendingCount();
          setSyncBadgeLabel('Synced');
        } else {
          setSyncBadgeLabel('Queued offline');
        }
      }
    },
    [refreshPendingCount, updateRemindersState, userId]
  );

  const startSpeechRecognition = useCallback(async (forceOnDevice = false) => {
    if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
      setVoiceHint('Voice recognition unavailable on this device — type below.');
      return;
    }

    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) {
      setVoiceHint('Microphone permission required to speak reminders.');
      return;
    }

    let locale = getPreferredLocale();
    let offlineInstalled = false;
    try {
      const supported = await ExpoSpeechRecognitionModule.getSupportedLocales({});
      if (supported.locales.length > 0 && !supported.locales.includes(locale)) {
        locale = supported.locales.find((l) => l.startsWith('en')) ?? 'en-US';
      }
      offlineInstalled = supported.installedLocales.some((l) => l.startsWith('en'));
    } catch {
      // Ignore locale capability lookup failures on older Android versions
    }

    const canUseOffline =
      ExpoSpeechRecognitionModule.supportsOnDeviceRecognition() && offlineInstalled;

    setVoiceHint(forceOnDevice ? 'Listening offline...' : null);
    setOfferOfflineVoiceDownload(false);

    ExpoSpeechRecognitionModule.start({
      lang: locale,
      interimResults: true,
      continuous: false,
      maxAlternatives: 5,
      addsPunctuation: true,
      contextualStrings: SPEECH_CONTEXT_TERMS,
      requiresOnDeviceRecognition: forceOnDevice || (canUseOffline && syncBadgeLabel === 'Offline'),
    });
  }, [syncBadgeLabel]);

  const toggleVoiceCapture = useCallback(async () => {
    if (isListening) {
      ExpoSpeechRecognitionModule.stop();
      return;
    }
    retriedOfflineSpeechRef.current = false;
    await startSpeechRecognition(false);
  }, [isListening, startSpeechRecognition]);

  useSpeechRecognitionEvent('start', () => setIsListening(true));
  useSpeechRecognitionEvent('end', () => setIsListening(false));
  useSpeechRecognitionEvent('nomatch', () => {
    setIsListening(false);
    setVoiceHint("Didn't catch that — tap to try again or type below.");
  });
  useSpeechRecognitionEvent('error', (event) => {
    setIsListening(false);
    if (
      event.error === 'network' &&
      !retriedOfflineSpeechRef.current &&
      ExpoSpeechRecognitionModule.supportsOnDeviceRecognition()
    ) {
      retriedOfflineSpeechRef.current = true;
      void startSpeechRecognition(true);
      return;
    }
    if (event.error === 'network' || event.error === 'language-not-supported') {
      setOfferOfflineVoiceDownload(Platform.OS === 'android');
      setVoiceHint('Offline voice pack not found — download once or type below.');
      return;
    }
    if (event.error !== 'aborted') {
      setVoiceHint(event.message || 'Voice capture stopped — type below or retry.');
    }
  });
  useSpeechRecognitionEvent('result', (event) => {
    const bestTranscript = selectBestSpeechTranscript(event.results ?? []);
    if (!bestTranscript) return;
    if (!event.isFinal) {
      setDraftText(bestTranscript);
      return;
    }

    const parsed = parseReminderInput(bestTranscript);
    if (parsed.parsedTimeWasExplicit) {
      setDraftText(bestTranscript);
      void addReminderFromText(bestTranscript);
    } else {
      setDraftText(parsed.title || bestTranscript);
      setVoiceHint('Added to box — type a time (e.g. "tomorrow 10am") or tap Add.');
    }
  });

  // Handle widget deep links (remind://capture?voice=true) and auth email links
  const incomingUrl = Linking.useURL();
  useEffect(() => {
    if (!incomingUrl) return;
    const parsed = Linking.parse(incomingUrl);
    if (parsed.queryParams?.voice === 'true' && !isListening) {
      void toggleVoiceCapture();
      return;
    }

    if (!supabase) return;
    const code = parsed.queryParams?.code;
    if (typeof code === 'string' && code.length > 0) {
      void supabase.auth.exchangeCodeForSession(code).then(({ error }) => {
        if (error) {
          setAuthSheetOpen(true);
          setAuthStatus({ tone: 'error', text: error.message });
        } else {
          setAuthStatus({ tone: 'success', text: 'Email verified and synced!' });
          setAuthSheetOpen(false);
        }
      });
      return;
    }

    const hashIndex = incomingUrl.indexOf('#');
    if (hashIndex !== -1) {
      const params = new URLSearchParams(incomingUrl.slice(hashIndex + 1));
      const access_token = params.get('access_token');
      const refresh_token = params.get('refresh_token');
      if (access_token && refresh_token) {
        void supabase.auth.setSession({ access_token, refresh_token }).then(({ error }) => {
          if (!error) {
            setAuthStatus({ tone: 'success', text: 'Signed in and syncing!' });
            setAuthSheetOpen(false);
          }
        });
      }
    }
  }, [incomingUrl, isListening, toggleVoiceCapture]);

  const handleComplete = useCallback(
    async (id: string) => {
      const nowIso = new Date().toISOString();
      const next = remindersRef.current.map((item) =>
        item.id === id
          ? {
              ...item,
              status: 'completed' as const,
              completed_at: nowIso,
              updated_at: nowIso,
            }
          : item
      );
      updateRemindersState(next);
      await cancelReminderNotifications(id);
      await queuePendingSync(id);
      await refreshPendingCount();
      setSelectedId(null);

      if (userId) {
        const ok = await updateRemoteReminderStatus(id, {
          status: 'completed',
          completed_at: nowIso,
          updated_at: nowIso,
        });
        if (ok) {
          await clearPendingSyncIds([id]);
          await refreshPendingCount();
        }
      }
    },
    [refreshPendingCount, updateRemindersState, userId]
  );

  const handleSnooze = useCallback(
    async (targetId: string | null, minutes: number) => {
      const id = targetId ?? selectedId;
      if (!id) return;
      const targetTime = new Date(Date.now() + minutes * 60 * 1000).toISOString();
      const nowIso = new Date().toISOString();

      let updatedItem: Reminder | null = null;
      const next = remindersRef.current.map((item) => {
        if (item.id !== id) return item;
        updatedItem = {
          ...item,
          status: 'snoozed' as const,
          due_at: targetTime,
          next_checkin_at: targetTime,
          updated_at: nowIso,
        };
        return updatedItem;
      });
      updateRemindersState(next);
      if (updatedItem) {
        await scheduleLocalCheckinMilestones(updatedItem);
      }
      await queuePendingSync(id);
      await refreshPendingCount();
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setSelectedId(null);

      if (userId) {
        const ok = await updateRemoteReminderStatus(id, {
          status: 'snoozed',
          due_at: targetTime,
          next_checkin_at: targetTime,
          updated_at: nowIso,
        });
        if (ok) {
          await clearPendingSyncIds([id]);
          await refreshPendingCount();
        }
      }
    },
    [refreshPendingCount, selectedId, updateRemindersState, userId]
  );

  const handleSaveEdit = useCallback(async () => {
    if (!selectedId) return;
    const text = editDraft.trim();
    if (!text) return;

    let editedItem: Reminder | null = null;
    const next = remindersRef.current.map((item) => {
      if (item.id !== selectedId) return item;
      editedItem = applyReminderEdit(item, text);
      return editedItem;
    });
    if (!editedItem) return;

    updateRemindersState(next);
    await scheduleLocalCheckinMilestones(editedItem);
    await queuePendingSync(selectedId);
    await refreshPendingCount();
    setSelectedId(null);

    if (userId) {
      const ok = await upsertRemoteReminder(editedItem);
      if (ok) {
        await clearPendingSyncIds([selectedId]);
        await refreshPendingCount();
      }
    }
  }, [editDraft, refreshPendingCount, selectedId, updateRemindersState, userId]);

  const handleDeleteReminder = useCallback(
    async (id: string) => {
      const next = remindersRef.current.filter((item) => item.id !== id);
      updateRemindersState(next);
      await cancelReminderNotifications(id);
      await queuePendingDelete(id);
      await refreshPendingCount();
      setSelectedId(null);

      if (userId) {
        const ok = await deleteRemoteReminder(id);
        if (ok) {
          await clearPendingDeleteIds([id]);
          await refreshPendingCount();
        }
      }
    },
    [refreshPendingCount, updateRemindersState, userId]
  );

  const handlePasswordAuth = useCallback(
    async (action: 'signin' | 'signup') => {
      const email = authEmail.trim();
      if (!supabase) {
        setAuthStatus({ tone: 'error', text: 'Cloud sync is not configured.' });
        return;
      }
      if (!email || !email.includes('@')) {
        setAuthStatus({ tone: 'error', text: 'Enter a valid email address.' });
        return;
      }
      if (authPassword.length < 6) {
        setAuthStatus({ tone: 'error', text: 'Password must be at least 6 characters.' });
        return;
      }

      setAuthBusy(true);
      setShowResendConfirm(false);
      setAuthStatus({ tone: 'info', text: action === 'signin' ? 'Signing in...' : 'Creating account...' });

      try {
        if (action === 'signin') {
          const res = await supabase.auth.signInWithPassword({ email, password: authPassword });
          if (res.error) {
            const unconfirmed = /confirm/i.test(res.error.message);
            setShowResendConfirm(unconfirmed);
            setAuthStatus({
              tone: 'error',
              text: unconfirmed
                ? 'Email not confirmed yet. Tap Resend below or check your inbox (then confirm or switch to Email Code).'
                : res.error.message,
            });
            return;
          }
          setAuthStatus(null);
          setAuthSheetOpen(false);
          return;
        }

        const redirectTo = Linking.createURL('auth-callback');
        const res = await supabase.auth.signUp({
          email,
          password: authPassword,
          options: { emailRedirectTo: redirectTo },
        });
        if (res.error) {
          setAuthStatus({ tone: 'error', text: res.error.message });
          return;
        }
        if (res.data.session) {
          setAuthStatus(null);
          setAuthSheetOpen(false);
          return;
        }
        setShowResendConfirm(true);
        setAuthStatus({
          tone: 'info',
          text: `Confirmation needed for ${email}. Confirm via email (or toggle Confirm Email OFF in Supabase Auth), then tap Sign In.`,
        });
      } catch (err) {
        setAuthStatus({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Network error — try again when online.',
        });
      } finally {
        setAuthBusy(false);
      }
    },
    [authEmail, authPassword]
  );

  const handleSendOtp = useCallback(async () => {
    const email = authEmail.trim();
    if (!supabase || !email.includes('@')) {
      setAuthStatus({ tone: 'error', text: 'Enter a valid email address first.' });
      return;
    }
    setAuthBusy(true);
    setAuthStatus({ tone: 'info', text: 'Sending login code/link...' });
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: Linking.createURL('auth-callback') },
      });
      if (error) {
        setAuthStatus({ tone: 'error', text: error.message });
      } else {
        setOtpRequested(true);
        setAuthStatus({
          tone: 'success',
          text: `Sent to ${email}. Tap the sign-in link in your email on this phone (or enter the 6-digit code if OTP tokens are enabled).`,
        });
      }
    } catch (err) {
      setAuthStatus({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Network error while sending code.',
      });
    } finally {
      setAuthBusy(false);
    }
  }, [authEmail]);

  const handleVerifyOtp = useCallback(async () => {
    const email = authEmail.trim();
    const token = otpCode.trim();
    if (!supabase || !email || token.length < 6) {
      setAuthStatus({ tone: 'error', text: 'Enter the 6-digit code from your email.' });
      return;
    }
    setAuthBusy(true);
    setAuthStatus({ tone: 'info', text: 'Verifying code...' });
    try {
      const { error } = await supabase.auth.verifyOtp({
        email,
        token,
        type: 'email',
      });
      if (error) {
        setAuthStatus({ tone: 'error', text: error.message });
      } else {
        setAuthStatus(null);
        setOtpRequested(false);
        setOtpCode('');
        setAuthSheetOpen(false);
      }
    } catch (err) {
      setAuthStatus({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Verification failed.',
      });
    } finally {
      setAuthBusy(false);
    }
  }, [authEmail, otpCode]);

  const handleResendConfirmation = useCallback(async () => {
    const email = authEmail.trim();
    if (!supabase || !email.includes('@')) return;
    setAuthBusy(true);
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email,
        options: { emailRedirectTo: Linking.createURL('auth-callback') },
      });
      setAuthStatus({
        tone: error ? 'error' : 'info',
        text: error ? error.message : `Confirmation email re-sent to ${email}.`,
      });
    } finally {
      setAuthBusy(false);
    }
  }, [authEmail]);

  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const reminderId = response.notification.request.content.data?.reminderId;
      if (typeof reminderId !== 'string') return;
      if (response.actionIdentifier === 'MARK_DONE') {
        void handleComplete(reminderId);
      } else if (response.actionIdentifier === 'SNOOZE_15M') {
        void handleSnooze(reminderId, 15);
      } else if (response.actionIdentifier === 'SNOOZE_1H') {
        void handleSnooze(reminderId, 60);
      }
    });
    return () => sub.remove();
  }, [handleComplete, handleSnooze]);

  const activeReminders = useMemo(
    () =>
      reminders
        .filter((r) => r.status !== 'completed')
        .sort((a, b) => new Date(a.due_at).getTime() - new Date(b.due_at).getTime()),
    [reminders]
  );

  const liveDraftPreview = useMemo(() => {
    if (!draftText.trim()) return null;
    return parseReminderInput(draftText);
  }, [draftText]);

  const selectedReminder = useMemo(
    () => activeReminders.find((r) => r.id === selectedId) ?? null,
    [activeReminders, selectedId]
  );

  useEffect(() => {
    setEditDraft(selectedReminder?.title ?? '');
  }, [selectedReminder?.id, selectedReminder?.title]);

  const bg = isDark ? '#0B0B0F' : '#FFFFFF';
  const inputBg = isDark ? '#16161C' : '#F1F5F9';
  const sheetBg = isDark ? '#13131A' : '#FFFFFF';
  const textColor = isDark ? '#FFFFFF' : '#0B0B0F';
  const mutedColor = isDark ? '#94A3B8' : '#64748B';

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: bg }]} edges={['top', 'bottom']}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Text style={[styles.appTitle, { color: textColor }]}>Remind</Text>
            <Text style={[styles.countBadge, { color: mutedColor }]}>
              {`${activeReminders.length} active`}
            </Text>
          </View>
          {isSupabaseConfigured ? (
            <Pressable
              onPress={() => {
                setAuthSheetOpen(true);
              }}
              hitSlop={10}
              style={[
                styles.syncPill,
                { backgroundColor: inputBg, marginRight: __DEV__ ? 44 : 0 },
              ]}
            >
              <View
                style={[
                  styles.syncDot,
                  {
                    backgroundColor: userId
                      ? syncBadgeLabel === 'Offline' || syncBadgeLabel === 'Queued offline'
                        ? '#F59E0B'
                        : '#10B981'
                      : '#F59E0B',
                  },
                ]}
              />
              <Text style={[styles.syncLabel, { color: textColor }]}>
                {userEmail
                  ? pendingCount > 0
                    ? `${userEmail.split('@')[0]} (${pendingCount})`
                    : userEmail.split('@')[0]
                  : pendingCount > 0
                    ? `Local (${pendingCount})`
                    : 'Sync'}
              </Text>
            </Pressable>
          ) : null}
        </View>

        <View style={styles.heroCapture}>
          <VoiceListenButton
            isListening={isListening}
            onToggleListen={toggleVoiceCapture}
            isDark={isDark}
          />
          <View style={[styles.inputBox, { backgroundColor: inputBg }]}>
            <TextInput
              value={draftText}
              onChangeText={(txt) => {
                setDraftText(txt);
                if (voiceHint) setVoiceHint(null);
              }}
              placeholder="Type a quiz, assignment, or errand..."
              placeholderTextColor={mutedColor}
              style={[styles.input, { color: textColor }]}
              returnKeyType="done"
              onSubmitEditing={() => void addReminderFromText(draftText)}
            />
            {draftText.trim().length > 0 ? (
              <Pressable
                onPress={() => void addReminderFromText(draftText)}
                hitSlop={10}
                style={styles.addBtn}
              >
                <Text style={styles.addBtnText}>Add</Text>
              </Pressable>
            ) : null}
          </View>
          {liveDraftPreview ? (
            <View style={styles.nlpPreview}>
              <Text style={styles.nlpToken}>
                {liveDraftPreview.parsedTimeWasExplicit
                  ? `${liveDraftPreview.title} · ${liveDraftPreview.category} · ${dayTimeFormatter.format(liveDraftPreview.due_at)}`
                  : `${liveDraftPreview.title} · ${liveDraftPreview.category} · +1h default (${dayTimeFormatter.format(liveDraftPreview.due_at)})`}
              </Text>
            </View>
          ) : null}
          {voiceHint ? (
            <View style={styles.voiceHintRow}>
              <Text style={[styles.voiceHintText, { color: mutedColor }]}>{voiceHint}</Text>
              {offerOfflineVoiceDownload ? (
                <Pressable
                  onPress={() => {
                    void ExpoSpeechRecognitionModule.androidTriggerOfflineModelDownload({
                      locale: getPreferredLocale(),
                    }).then((res) => {
                      setVoiceHint(res.message || `Offline model: ${res.status}`);
                      setOfferOfflineVoiceDownload(false);
                    });
                  }}
                >
                  <Text style={styles.voiceDownloadLink}>Download Offline Voice</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>

        <View style={styles.listSection}>
          <Text style={[styles.sectionLabel, { color: mutedColor }]}>Up Next</Text>
          <FlashList
            data={activeReminders}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => {
              const bucket = getChronologicalBucket(item.due_at);
              return (
                <ReminderRow
                  id={item.id}
                  title={item.title}
                  category={item.category}
                  dueLabel={formatDueLabel(item.due_at, bucket)}
                  bucket={bucket}
                  escalationCount={item.escalation_count}
                  isDark={isDark}
                  onComplete={(id) => void handleComplete(id)}
                  onOpenActions={setSelectedId}
                />
              );
            }}
            ListEmptyComponent={
              <View style={styles.emptyState}>
                <Text style={[styles.emptyText, { color: mutedColor }]}>
                  Tap above to speak or type your next quiz or errand. Works offline too.
                </Text>
              </View>
            }
          />
        </View>

        <Modal
          visible={selectedReminder !== null}
          transparent
          animationType="slide"
          statusBarTranslucent
          onRequestClose={() => setSelectedId(null)}
        >
          <View style={styles.modalRoot}>
            <Pressable
              style={styles.modalBackdrop}
              onPress={() => setSelectedId(null)}
            />
            <KeyboardAvoidingView
              behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
              style={[styles.authModalCard, { backgroundColor: sheetBg }]}
            >
              <View style={styles.modalHandle} />
              <Text style={[styles.authTitle, { color: textColor }]} numberOfLines={2}>
                {selectedReminder?.title ?? ''}
              </Text>
              <Text style={[styles.authSubtitle, { color: mutedColor }]}>
                {selectedReminder
                  ? `${selectedReminder.category} · ${dayTimeFormatter.format(new Date(selectedReminder.due_at))}`
                  : ''}
              </Text>

              <View style={styles.editRow}>
                <TextInput
                  value={editDraft}
                  onChangeText={setEditDraft}
                  placeholder="Edit title or add time (e.g. tomorrow 10am)"
                  placeholderTextColor={mutedColor}
                  returnKeyType="done"
                  onSubmitEditing={() => void handleSaveEdit()}
                  style={[styles.authInput, { backgroundColor: inputBg, color: textColor, flex: 1 }]}
                />
                <Pressable
                  onPress={() => void handleSaveEdit()}
                  style={[styles.saveBtn]}
                >
                  <Text style={styles.authBtnTextLight}>Save</Text>
                </Pressable>
              </View>

              <Pressable
                onPress={() => selectedReminder && void handleComplete(selectedReminder.id)}
                style={[styles.authBtn, { backgroundColor: '#2563EB' }]}
              >
                <Text style={styles.authBtnTextLight}>Mark Done</Text>
              </Pressable>

              <View style={styles.authRow}>
                <Pressable
                  onPress={() => void handleSnooze(null, 15)}
                  style={[styles.authBtn, { backgroundColor: inputBg, flex: 1 }]}
                >
                  <Text style={[styles.authBtnText, { color: textColor }]}>+15 min</Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleSnooze(null, 60)}
                  style={[styles.authBtn, { backgroundColor: inputBg, flex: 1 }]}
                >
                  <Text style={[styles.authBtnText, { color: textColor }]}>+1 hour</Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleSnooze(null, 24 * 60)}
                  style={[styles.authBtn, { backgroundColor: inputBg, flex: 1 }]}
                >
                  <Text style={[styles.authBtnText, { color: textColor }]}>Tomorrow</Text>
                </Pressable>
              </View>

              <Pressable
                onPress={() => selectedReminder && void handleDeleteReminder(selectedReminder.id)}
                style={styles.deleteBtn}
              >
                <Text style={styles.deleteBtnText}>Delete Reminder</Text>
              </Pressable>
            </KeyboardAvoidingView>
          </View>
        </Modal>

        <Modal
          visible={authSheetOpen}
          transparent
          animationType="slide"
          statusBarTranslucent
          onRequestClose={() => setAuthSheetOpen(false)}
        >
          <View style={styles.modalRoot}>
            <Pressable
              style={styles.modalBackdrop}
              onPress={() => setAuthSheetOpen(false)}
            />
            <KeyboardAvoidingView
              behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
              style={[styles.authModalCard, { backgroundColor: sheetBg }]}
            >
              <View style={styles.modalHandle} />
              <Text style={[styles.authTitle, { color: textColor }]}>
                {userId ? 'Cross-Device Sync' : 'Connect Android & Web'}
              </Text>
              <Text style={[styles.authSubtitle, { color: mutedColor }]}>
                {userId
                  ? `Signed in as ${userEmail}. ${pendingCount > 0 ? `${pendingCount} offline items waiting to sync.` : 'Up to date across devices.'}`
                  : 'Use the same email on Android and Web. Offline tasks stay saved locally and merge on sign-in.'}
              </Text>

              {userId ? (
                <View style={styles.authForm}>
                  <Pressable
                    onPress={() => {
                      if (userId) void syncFromCloud(userId);
                    }}
                    style={[styles.authBtn, { backgroundColor: '#2563EB' }]}
                  >
                    <Text style={styles.authBtnTextLight}>
                      {pendingCount > 0 ? `Sync Now (${pendingCount} queued)` : 'Sync Now'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      void supabase?.auth.signOut();
                      setSyncBadgeLabel(null);
                      setAuthSheetOpen(false);
                    }}
                    style={[styles.authBtn, { backgroundColor: inputBg }]}
                  >
                    <Text style={[styles.authBtnText, { color: textColor }]}>Sign Out</Text>
                  </Pressable>
                </View>
              ) : (
                <View style={styles.authForm}>
                  <View style={[styles.modeSwitch, { backgroundColor: inputBg }]}>
                    <Pressable
                      onPress={() => {
                        setAuthMode('password');
                        setAuthStatus(null);
                      }}
                      style={[
                        styles.modeBtn,
                        authMode === 'password' && { backgroundColor: '#2563EB' },
                      ]}
                    >
                      <Text
                        style={[
                          styles.modeBtnText,
                          { color: authMode === 'password' ? '#FFFFFF' : mutedColor },
                        ]}
                      >
                        Password
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        setAuthMode('otp');
                        setAuthStatus(null);
                      }}
                      style={[
                        styles.modeBtn,
                        authMode === 'otp' && { backgroundColor: '#2563EB' },
                      ]}
                    >
                      <Text
                        style={[
                          styles.modeBtnText,
                          { color: authMode === 'otp' ? '#FFFFFF' : mutedColor },
                        ]}
                      >
                        Email Code
                      </Text>
                    </Pressable>
                  </View>

                  <TextInput
                    value={authEmail}
                    onChangeText={setAuthEmail}
                    placeholder="you@example.com"
                    placeholderTextColor={mutedColor}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="email-address"
                    style={[styles.authInput, { backgroundColor: inputBg, color: textColor }]}
                  />

                  {authMode === 'password' ? (
                    <TextInput
                      value={authPassword}
                      onChangeText={setAuthPassword}
                      placeholder="Password (6+ chars)"
                      placeholderTextColor={mutedColor}
                      secureTextEntry
                      autoCapitalize="none"
                      style={[styles.authInput, { backgroundColor: inputBg, color: textColor }]}
                    />
                  ) : otpRequested ? (
                    <TextInput
                      value={otpCode}
                      onChangeText={setOtpCode}
                      placeholder="6-digit code from email"
                      placeholderTextColor={mutedColor}
                      keyboardType="number-pad"
                      maxLength={8}
                      style={[styles.authInput, { backgroundColor: inputBg, color: textColor }]}
                    />
                  ) : null}

                  {authStatus ? (
                    <Text
                      style={[
                        styles.authStatusText,
                        {
                          color:
                            authStatus.tone === 'error'
                              ? '#EF4444'
                              : authStatus.tone === 'success'
                                ? '#10B981'
                                : mutedColor,
                        },
                      ]}
                    >
                      {authStatus.text}
                    </Text>
                  ) : null}

                  {authMode === 'password' ? (
                    <>
                      <View style={styles.authRow}>
                        <Pressable
                          disabled={authBusy}
                          onPress={() => void handlePasswordAuth('signin')}
                          style={[styles.authBtn, { backgroundColor: '#2563EB', flex: 1 }]}
                        >
                          <Text style={styles.authBtnTextLight}>Sign In</Text>
                        </Pressable>
                        <Pressable
                          disabled={authBusy}
                          onPress={() => void handlePasswordAuth('signup')}
                          style={[styles.authBtn, { backgroundColor: inputBg, flex: 1 }]}
                        >
                          <Text style={[styles.authBtnText, { color: textColor }]}>Sign Up</Text>
                        </Pressable>
                      </View>
                      {showResendConfirm ? (
                        <Pressable
                          disabled={authBusy}
                          onPress={() => void handleResendConfirmation()}
                          style={styles.resendLink}
                        >
                          <Text style={styles.resendLinkText}>Resend Confirmation Email</Text>
                        </Pressable>
                      ) : null}
                    </>
                  ) : (
                    <View style={styles.authRow}>
                      <Pressable
                        disabled={authBusy}
                        onPress={() => void handleSendOtp()}
                        style={[
                          styles.authBtn,
                          { backgroundColor: otpRequested ? inputBg : '#2563EB', flex: 1 },
                        ]}
                      >
                        <Text
                          style={
                            otpRequested
                              ? [styles.authBtnText, { color: textColor }]
                              : styles.authBtnTextLight
                          }
                        >
                          {otpRequested ? 'Resend Code' : 'Send Login Code'}
                        </Text>
                      </Pressable>
                      {otpRequested ? (
                        <Pressable
                          disabled={authBusy}
                          onPress={() => void handleVerifyOtp()}
                          style={[styles.authBtn, { backgroundColor: '#2563EB', flex: 1 }]}
                        >
                          <Text style={styles.authBtnTextLight}>Verify Code</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  )}
                </View>
              )}
            </KeyboardAvoidingView>
          </View>
        </Modal>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 4,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 10,
  },
  appTitle: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  countBadge: {
    fontSize: 13,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  syncPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  syncDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  syncLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  heroCapture: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 14,
    gap: 10,
  },
  inputBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    paddingHorizontal: 14,
    minHeight: 48,
  },
  input: {
    flex: 1,
    fontSize: 16,
    paddingVertical: 10,
  },
  addBtn: {
    backgroundColor: '#2563EB',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 10,
    marginLeft: 8,
  },
  addBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  nlpPreview: {
    paddingHorizontal: 4,
  },
  nlpToken: {
    color: '#2563EB',
    fontSize: 13,
    fontWeight: '600',
  },
  voiceHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    gap: 8,
  },
  voiceHintText: {
    fontSize: 12,
    flex: 1,
  },
  voiceDownloadLink: {
    color: '#2563EB',
    fontSize: 12,
    fontWeight: '600',
  },
  listSection: {
    flex: 1,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    paddingHorizontal: 20,
    paddingBottom: 6,
  },
  emptyState: {
    paddingHorizontal: 32,
    paddingVertical: 36,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalBackdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  authModalCard: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 32,
    gap: 12,
  },
  modalHandle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(148,163,184,0.4)',
    marginBottom: 4,
  },
  authTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  authSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  authForm: {
    gap: 10,
    marginTop: 4,
  },
  modeSwitch: {
    flexDirection: 'row',
    borderRadius: 12,
    padding: 4,
    gap: 4,
  },
  modeBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 9,
    alignItems: 'center',
  },
  modeBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  authInput: {
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
  },
  authRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  authBtn: {
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  authBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
  authBtnTextLight: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  authStatusText: {
    fontSize: 13,
    lineHeight: 18,
  },
  resendLink: {
    alignSelf: 'center',
    paddingVertical: 6,
  },
  resendLinkText: {
    color: '#2563EB',
    fontSize: 13,
    fontWeight: '600',
  },
  editRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  saveBtn: {
    backgroundColor: '#2563EB',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  deleteBtn: {
    alignItems: 'center',
    paddingVertical: 10,
  },
  deleteBtnText: {
    color: '#EF4444',
    fontSize: 14,
    fontWeight: '600',
  },
});
