import { useEffect } from 'react';
import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import * as Notifications from 'expo-notifications';
import { SafeAreaProvider } from 'react-native-safe-area-context';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

async function configureAndroidNotificationChannels() {
  if (Platform.OS !== 'android') return;

  await Notifications.setNotificationChannelAsync('accountability-critical', {
    name: 'Urgent Deadlines & Quizzes',
    importance: Notifications.AndroidImportance.MAX,
    vibrationPattern: [0, 250, 150, 250],
    lightColor: '#2563EB',
  });

  await Notifications.setNotificationChannelAsync('accountability-normal', {
    name: 'Errands & Check-ins',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 180],
    lightColor: '#2563EB',
  });

  await Notifications.setNotificationCategoryAsync('REMINDER_CHECKIN', [
    {
      identifier: 'MARK_DONE',
      buttonTitle: 'Done',
      options: { opensAppToForeground: false },
    },
    {
      identifier: 'SNOOZE_15M',
      buttonTitle: '+15m',
      options: { opensAppToForeground: false },
    },
    {
      identifier: 'SNOOZE_1H',
      buttonTitle: '+1h',
      options: { opensAppToForeground: false },
    },
  ]);
}

export default function RootLayout() {
  useEffect(() => {
    void configureAndroidNotificationChannels();
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <Stack screenOptions={{ headerShown: false }} />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
