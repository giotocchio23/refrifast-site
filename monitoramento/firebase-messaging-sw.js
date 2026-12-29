importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');
// Ativa na hora: sem isto, na 1a instalacao (Android) o getToken roda com o SW ainda
// "installing"/"waiting" e o subscribe do push falha mesmo com a permissao concedida.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
firebase.initializeApp({apiKey:"AIzaSyDjwnOHvLDI1R-x28wnwMweiMNfl9celwY",authDomain:"refrifastgo.firebaseapp.com",databaseURL:"https://refrifastgo-default-rtdb.firebaseio.com",projectId:"refrifastgo",messagingSenderId:"694306247301",appId:"1:694306247301:web:9c1e5d3a2b7f4e8d0c6a5b"});
const m = firebase.messaging();
m.onBackgroundMessage((p) => {
  const n = p.notification || {};
  const d = p.data || {};
  return self.registration.showNotification(n.title || d.title || 'RefrifastGo alerta', {
    body: n.body || d.body || '',
    requireInteraction: true,
    vibrate: [400, 200, 400],
    icon: '/monitoramento/urso.png',
    badge: '/monitoramento/urso.png',
    data: { url: (p.fcmOptions && p.fcmOptions.link) || d.url || '/monitoramento/' }
  });
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/monitoramento/';
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    for (const c of cs) { if (c.url.includes('/monitoramento/') && 'focus' in c) return c.focus(); }
    return clients.openWindow(url);
  }));
});
