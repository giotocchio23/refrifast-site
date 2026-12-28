// Service worker mínimo (PWA instalável). Não cacheia dados do Firebase.
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('fetch', e => { /* rede sempre: temperatura tem que ser ao vivo */ });
