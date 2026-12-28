importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');
firebase.initializeApp({apiKey:"AIzaSyDjwnOHvLDI1R-x28wnwMweiMNfl9celwY",authDomain:"refrifastgo.firebaseapp.com",databaseURL:"https://refrifastgo-default-rtdb.firebaseio.com",projectId:"refrifastgo",messagingSenderId:"694306247301"});
const m=firebase.messaging();
m.onBackgroundMessage(p=>self.registration.showNotification(p.notification?.title||'RefrifastGo alerta',{body:p.notification?.body||'',requireInteraction:true,vibrate:[400,200,400]}));
