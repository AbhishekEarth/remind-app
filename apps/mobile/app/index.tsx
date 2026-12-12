import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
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
import { Host, BottomSheet, Column, Button as ExpoButton, Text as ExpoText } from '@expo/ui';
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition';
import {
  getChronologicalBucket,
  parseReminderInput,
  type ChronologicalBucket,
  type Reminder,
} from '@remind/shared';
import { ReminderRow } from '../src/components/ReminderRow';
import { VoiceListenButton } from '../src/components/VoiceListenButton';
import {
  buildLocalReminder,
  loadLocalReminders,
  queuePendingSync,
  saveLocalReminders,
} from '../src/lib/storage';
import { isSupabaseConfigured, supabase } from '../src/lib/supabase';
import {
  fetchRemoteReminders,
  subscribeToReminders,
  updateRemoteReminderStatus,
  upsertDeviceToken,
  upsertRemoteReminder,
} from '../src/lib/sync';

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

async function scheduleLocalCheckinNotification(reminder: Reminder): Promise<void> {
  if (!reminder.next_checkin_at) return;
  const triggerDate = new Date(reminder.next_checkin_at);
  if (triggerDate.getTime() <= Date.now()) return;

  await Notifications.scheduleNotificationAsync({
    content: {
      title: reminder.title,
      body: `Did you finish this ${reminder.category}?`,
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
}

export default function HomeScreen() {
  const isDark = useColorScheme() === 'dark';
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [draftText, setDraftText] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [authSheetOpen, setAuthSheetOpen] = useState(false);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authStatus, setAuthStatus] = useState<string | null>(null);

  const syncFromCloud = useCallback(async (uid: string) => {
    const remote = await fetchRemoteReminders(uid);
    setReminders(remote);
    void saveLocalReminders(remote);
  }, []);

  useEffect(() => {
    void loadLocalReminders().then(setReminders);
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
  }, [syncFromCloud]);

  useEffect(() => {
    if (!userId) return;
    const unsubscribe = subscribeToReminders(userId, () => {
      void syncFromCloud(userId);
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
        // Device push tokens require a native build/FCM config; local alerts still work
      }
    });

    return unsubscribe;
  }, [syncFromCloud, userId]);

  useSpeechRecognitionEvent('start', () => setIsListening(true));
  useSpeechRecognitionEvent('end', () => setIsListening(false));
  useSpeechRecognitionEvent('result', (event) => {
    const transcript = event.results?.[0]?.transcript;
    if (transcript) {
      setDraftText(transcript);
      if (event.isFinal) {
        void addReminderFromText(transcript);
      }
    }
  });

  const addReminderFromText = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;

      const newReminder = buildLocalReminder(clean, userId ?? 'local-user');
      setReminders((prev) => {
        const next = [newReminder, ...prev];
        void saveLocalReminders(next);
        return next;
      });
      await queuePendingSync(newReminder.id);
      await scheduleLocalCheckinNotification(newReminder);
      setDraftText('');
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

      if (userId) {
        await upsertRemoteReminder(newReminder);
      }
    },
    [userId]
  );

  const toggleVoiceCapture = useCallback(async () => {
    if (isListening) {
      ExpoSpeechRecognitionModule.stop();
      return;
    }
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) return;

    ExpoSpeechRecognitionModule.start({
      lang: 'en-US',
      interimResults: true,
      continuous: false,
    });
  }, [isListening]);

  // Support Android Widget / Quick Tile deep link: remind://capture?voice=true
  const incomingUrl = Linking.useURL();
  useEffect(() => {
    if (!incomingUrl) return;
    const parsed = Linking.parse(incomingUrl);
    if (parsed.queryParams?.voice === 'true' && !isListening) {
      void toggleVoiceCapture();
    }
  }, [incomingUrl, isListening, toggleVoiceCapture]);

  const handleComplete = useCallback(
    (id: string) => {
      const nowIso = new Date().toISOString();
      setReminders((prev) => {
        const next = prev.map((item) =>
          item.id === id
            ? {
                ...item,
                status: 'completed' as const,
                completed_at: nowIso,
                updated_at: nowIso,
              }
            : item
        );
        void saveLocalReminders(next);
        return next;
      });
      setSelectedId(null);

      if (userId) {
        void updateRemoteReminderStatus(id, {
          status: 'completed',
          completed_at: nowIso,
          updated_at: nowIso,
        });
      }
    },
    [userId]
  );

  const handleSnooze = useCallback(
    (minutes: number) => {
      if (!selectedId) return;
      const targetTime = new Date(Date.now() + minutes * 60 * 1000).toISOString();
      const nowIso = new Date().toISOString();
      const id = selectedId;

      setReminders((prev) => {
        const next = prev.map((item) =>
          item.id === id
            ? {
                ...item,
                status: 'snoozed' as const,
                due_at: targetTime,
                next_checkin_at: targetTime,
                updated_at: nowIso,
              }
            : item
        );
        void saveLocalReminders(next);
        return next;
      });
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setSelectedId(null);

      if (userId) {
        void updateRemoteReminderStatus(id, {
          status: 'snoozed',
          due_at: targetTime,
          next_checkin_at: targetTime,
          updated_at: nowIso,
        });
      }
    },
    [selectedId, userId]
  );

  const handleAuth = useCallback(
    async (mode: 'signin' | 'signup') => {
      if (!supabase || !authEmail.trim() || !authPassword) return;
      setAuthStatus('Working...');
      const res =
        mode === 'signin'
          ? await supabase.auth.signInWithPassword({
              email: authEmail.trim(),
              password: authPassword,
            })
          : await supabase.auth.signUp({
              email: authEmail.trim(),
              password: authPassword,
            });
      if (res.error) {
        setAuthStatus(res.error.message);
      } else {
        setAuthStatus(null);
        setAuthSheetOpen(false);
      }
    },
    [authEmail, authPassword]
  );

  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const reminderId = response.notification.request.content.data?.reminderId;
      if (typeof reminderId !== 'string') return;
      if (response.actionIdentifier === 'MARK_DONE') {
        handleComplete(reminderId);
      }
    });
    return () => sub.remove();
  }, [handleComplete]);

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

  const bg = isDark ? '#0B0B0F' : '#FFFFFF';
  const inputBg = isDark ? '#16161C' : '#F1F5F9';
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
              onPress={() => setAuthSheetOpen(true)}
              hitSlop={10}
              style={[styles.syncPill, { backgroundColor: inputBg }]}
            >
              <View
                style={[
                  styles.syncDot,
                  { backgroundColor: userId ? '#10B981' : '#F59E0B' },
                ]}
              />
              <Text style={[styles.syncLabel, { color: textColor }]}>
                {userEmail ? userEmail.split('@')[0] : 'Sync'}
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
              onChangeText={setDraftText}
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
                {`${liveDraftPreview.category} · ${dayTimeFormatter.format(liveDraftPreview.due_at)}`}
              </Text>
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
                  onComplete={handleComplete}
                  onOpenActions={setSelectedId}
                />
              );
            }}
            ListEmptyComponent={
              <View style={styles.emptyState}>
                <Text style={[styles.emptyText, { color: mutedColor }]}>
                  Tap above to speak or type your next quiz or errand.
                </Text>
              </View>
            }
          />
        </View>

        <Host>
          <BottomSheet
            isPresented={selectedReminder !== null}
            onDismiss={() => setSelectedId(null)}
          >
            <Column>
              <ExpoText>{selectedReminder ? selectedReminder.title : ''}</ExpoText>
              <ExpoButton onPress={() => selectedReminder && handleComplete(selectedReminder.id)}>
                Mark Done
              </ExpoButton>
              <ExpoButton onPress={() => handleSnooze(15)}>+15 min</ExpoButton>
              <ExpoButton onPress={() => handleSnooze(60)}>+1 hour</ExpoButton>
              <ExpoButton onPress={() => handleSnooze(24 * 60)}>Tomorrow</ExpoButton>
            </Column>
          </BottomSheet>
        </Host>

        <Host>
          <BottomSheet
            isPresented={authSheetOpen}
            onDismiss={() => setAuthSheetOpen(false)}
          >
            <View style={styles.authSheet}>
              <Text style={[styles.authTitle, { color: textColor }]}>
                {userId ? 'Cross-Device Sync Active' : 'Connect Android & Web'}
              </Text>
              {userId ? (
                <Pressable
                  onPress={() => {
                    void supabase?.auth.signOut();
                    setAuthSheetOpen(false);
                  }}
                  style={[styles.authBtn, { backgroundColor: inputBg }]}
                >
                  <Text style={[styles.authBtnText, { color: textColor }]}>Sign Out</Text>
                </Pressable>
              ) : (
                <View style={styles.authForm}>
                  <TextInput
                    value={authEmail}
                    onChangeText={setAuthEmail}
                    placeholder="you@example.com"
                    placeholderTextColor={mutedColor}
                    autoCapitalize="none"
                    keyboardType="email-address"
                    style={[styles.authInput, { backgroundColor: inputBg, color: textColor }]}
                  />
                  <TextInput
                    value={authPassword}
                    onChangeText={setAuthPassword}
                    placeholder="Password (6+ chars)"
                    placeholderTextColor={mutedColor}
                    secureTextEntry
                    style={[styles.authInput, { backgroundColor: inputBg, color: textColor }]}
                  />
                  {authStatus ? (
                    <Text style={styles.authStatusText}>{authStatus}</Text>
                  ) : null}
                  <View style={styles.authRow}>
                    <Pressable
                      onPress={() => void handleAuth('signin')}
                      style={[styles.authBtn, { backgroundColor: '#2563EB', flex: 1 }]}
                    >
                      <Text style={styles.authBtnTextLight}>Sign In</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void handleAuth('signup')}
                      style={[styles.authBtn, { backgroundColor: inputBg, flex: 1 }]}
                    >
                      <Text style={[styles.authBtnText, { color: textColor }]}>Sign Up</Text>
                    </Pressable>
                  </View>
                </View>
              )}
            </View>
          </BottomSheet>
        </Host>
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
    textTransform: 'capitalize',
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
  authSheet: {
    padding: 20,
    gap: 12,
  },
  authTitle: {
    fontSize: 17,
    fontWeight: '600',
  },
  authForm: {
    gap: 10,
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
    paddingVertical: 12,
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
    color: '#EF4444',
    fontSize: 13,
  },
});
