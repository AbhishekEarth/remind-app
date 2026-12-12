/* Web Push Service Worker for Laptop/Desktop Cross-Device Accountability */

self.addEventListener('push', (event) => {
  if (!event.data) return;
  const payload = event.data.json();

  if (payload.type === 'DISMISS_REMINDER' && payload.reminderId) {
    event.waitUntil(
      self.registration.getNotifications({ tag: payload.reminderId }).then((notifications) => {
        notifications.forEach((n) => n.close());
      })
    );
    return;
  }

  const title = payload.title || 'Reminder Check-In';
  const options = {
    body: payload.body || 'Did you finish this?',
    tag: payload.reminderId || 'remind-checkin',
    requireInteraction: payload.urgencyTier === 'critical',
    data: {
      reminderId: payload.reminderId,
      url: payload.url || '/app',
    },
    actions: [
      { action: 'MARK_DONE', title: 'Done' },
      { action: 'SNOOZE_15M', title: '+15m' },
      { action: 'SNOOZE_1H', title: '+1h' },
    ],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { reminderId, url } = event.notification.data || {};
  const action = event.action || 'OPEN';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: 'NOTIFICATION_ACTION', action, reminderId });
      }
      if (action === 'OPEN' && clients.length > 0) {
        return clients[0].focus();
      }
      if (action === 'OPEN' && self.clients.openWindow) {
        return self.clients.openWindow(url || '/');
      }
      return undefined;
    })
  );
});
