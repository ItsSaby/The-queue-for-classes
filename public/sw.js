// This worker never caches authenticated API responses.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()))
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()))
function receipts(){
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open('poryadok-web-push',1)
    open.onupgradeneeded=()=>open.result.createObjectStore('receipts').createIndex('time','time')
    open.onsuccess=()=>resolve(open.result)
    open.onerror=()=>reject(open.error)
  })
}
self.addEventListener('message',event=>{
  if(event.data?.type!=='push-channel' || !event.ports[0])return
  event.waitUntil((async()=>{
    const db=await receipts()
    try{await new Promise((ok,fail)=>{
      const tx=db.transaction('receipts','readwrite'),store=tx.objectStore('receipts')
      store.put({value:event.data.channel || null},'channel')
      tx.oncomplete=ok;tx.onabort=()=>fail(tx.error)
    });event.ports[0].postMessage(true)}finally{db.close()}
  })())
})
async function firstReceipt(id,channel){
  const db=await receipts()
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction('receipts','readwrite'),store=tx.objectStore('receipts')
    const gate=store.get('channel');let fresh=false
    const get=store.get(id)
    get.onsuccess=()=>{if(gate.result?.value===channel && channel && !get.result){store.put({time:Date.now()},id);fresh=true}}
    // All transport TTLs are below one hour. Keep a week to cover retries.
    const old=store.index('time').openCursor(IDBKeyRange.upperBound(Date.now()-7*86400000))
    old.onsuccess=()=>{const c=old.result;if(c){c.delete();c.continue()}}
    tx.oncomplete=()=>resolve(fresh);tx.onabort=()=>reject(tx.error)
  })}finally{db.close()}
}
self.addEventListener('push',event=>{
  if(!event.data)return
  const msg=event.data.json()
  if(typeof msg.id!=='string' || typeof msg.lesson!=='string')return
  event.waitUntil((async()=>{
    if(!await firstReceipt(msg.id,msg.channel))return
    await self.registration.showNotification(msg.title,{body:msg.body,lang:'ru',tag:msg.tag,
      icon:'/icons/192.png',data:{lesson:msg.lesson}})
  })())
})
self.addEventListener('notificationclick',event=>{
  event.notification.close()
  const lesson=event.notification.data?.lesson
  const url=new URL('/',self.location.origin)
  if(typeof lesson==='string')url.searchParams.set('lesson',lesson)
  event.waitUntil((async()=>{
    const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true})
    for(const client of clients){
      if(new URL(client.url).origin!==url.origin)continue
      try{const target=await client.navigate(url.href);if(target){await target.focus();return}}catch{}
    }
    await self.clients.openWindow(url.href)
  })())
})

// Some browsers rotate an existing subscription without reopening the app.
// Only renew an already enrolled browser with an active account session.
self.addEventListener('pushsubscriptionchange',event=>{
  if(!event.oldSubscription || !event.newSubscription)return
  event.waitUntil((async()=>{
    const state=await fetch('/api/push/settings',{cache:'no-store'})
    if(!state.ok)return
    const settings=await state.json()
    if(settings.endpoint!==event.oldSubscription.endpoint)return
    await fetch('/api/push/enable',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({subscription:event.newSubscription.toJSON(),prefs:settings.prefs})})
  })())
})
