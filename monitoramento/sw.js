// Service worker v2 — invalida cache antigo e nunca cacheia index/dados.
const CACHE='refrifastgo-monitoramento-v2';
self.addEventListener('install',e=>{e.waitUntil(self.skipWaiting());});
self.addEventListener('activate',e=>{e.waitUntil((async()=>{
  const keys=await caches.keys();
  await Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)));
  await self.clients.claim();
})());});
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url);
  const isIndex=e.request.mode==='navigate'||url.pathname.endsWith('/')||url.pathname.endsWith('/index.html');
  if(isIndex||url.hostname.includes('firebaseio.com')||url.hostname.includes('googleapis.com')){
    e.respondWith(fetch(e.request,{cache:'no-store'}));
    return;
  }
  e.respondWith(fetch(e.request));
});
