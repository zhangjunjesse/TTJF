'use strict';

function reminderIds(value) {
  const id = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
  return value && typeof value.familyId === 'string' && id.test(value.familyId)
    && typeof value.taskId === 'string' && id.test(value.taskId);
}

self.addEventListener('push', event => {
  let reminder;
  try { reminder = event.data && event.data.json(); } catch (error) { return; }
  if (!reminderIds(reminder)) return;
  event.waitUntil(self.registration.showNotification('小小向前 · 到点提醒', {
    body: typeof reminder.title === 'string' ? reminder.title.slice(0, 120) : '打开查看提醒',
    icon: '/assets/app-icon-192.png',
    tag: typeof reminder.tag === 'string' ? reminder.tag.slice(0, 200) : undefined,
    data: { familyId: reminder.familyId, taskId: reminder.taskId }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = event.notification.data;
  const url = reminderIds(target) ? '/#reminder=' + target.familyId + '&task=' + target.taskId : '/';
  event.waitUntil(self.clients.openWindow(url));
});
