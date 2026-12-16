const labels={position:'Изменение позиции',approach:'Приближение очереди',opening:'Новые пары и открытие записи',schedule:'Перенос открытия и изменения моих пар',reminder:'За 15 минут до открытия'}
const regPromise=('serviceWorker' in navigator && window.isSecureContext)
  ?navigator.serviceWorker.register('/sw.js',{scope:'/'}).then(()=>navigator.serviceWorker.ready).catch(()=>null)
  :Promise.resolve(null)
function bytes(s){return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0))}
function sameKey(sub,key){
  const buf=sub?.options?.applicationServerKey
  return !buf || (key && bytes(key).length===buf.byteLength && bytes(key).every((n,i)=>n===new Uint8Array(buf)[i]))
}
async function setChannel(reg,channel){
  if(!reg?.active)return
  await new Promise((resolve,reject)=>{
    const pair=new MessageChannel()
    const timer=setTimeout(()=>{pair.port1.close();reject(Error('Повторите подключение уведомлений.'))},4000)
    pair.port1.onmessage=()=>{clearTimeout(timer);pair.port1.close();resolve()}
    reg.active.postMessage({type:'push-channel',channel},[pair.port2])
  })
}
// Reconcile a surviving browser subscription after switching accounts. Never ask for permission here.
export async function reconcileSignedInDevice(request){
  const reg=await regPromise,sub=await reg?.pushManager?.getSubscription()
  if(!sub)return
  const current=await request('push/settings')
  await setChannel(reg,current.endpoint===sub.endpoint?current.channel:null)
}
export async function forgetBrowserSubscription(){
  const reg=await regPromise
  await setChannel(reg,null)
  const sub=await reg?.pushManager?.getSubscription()
  if(sub)await sub.unsubscribe()
}
export async function openNotifications({show,request}){
  const root=document.createElement('section')
  show('notifications','Профиль','<h2>Уведомления</h2><div id="push-panel" aria-live="polite">Загрузка…</div>')
  const panel=document.querySelector('#push-panel')
  try{
    const [reg,server]=await Promise.all([regPromise,request('push/settings')])
    if(!panel.isConnected)return
    const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel' && navigator.maxTouchPoints>1)
    const needsInstall=ios && !(navigator.standalone || matchMedia('(display-mode: standalone)').matches)
    const supported=Boolean(reg?.pushManager && 'Notification' in window)
    let sub=await reg?.pushManager?.getSubscription()
    let active=Boolean(supported && Notification.permission==='granted' && sub && sub.endpoint===server.endpoint && sameKey(sub,server.publicKey))
    let prefs={...server.prefs}
    panel.replaceChildren(root)
    root.innerHTML='<p>Настройки действуют на этом устройстве.</p><p class="note" data-status></p><div class="stack push-options"></div><p data-hint></p><button class="primary" type="button"></button> <button class="link" type="button" hidden>Отключить прежнюю подписку</button><p role="alert" class="formerror"></p>'
    const options=root.querySelector('.push-options'),control=root.querySelector('button'),hint=root.querySelector('[data-hint]'),error=root.querySelector('[role=alert]')
    for(const [key,label] of Object.entries(labels)){
      const row=document.createElement('label'),check=document.createElement('input')
      check.type='checkbox';check.checked=prefs[key];check.name=key;row.append(check,document.createTextNode(label));options.append(row)
    }
    function lock(locked){for(const el of root.querySelectorAll('input,button'))el.disabled=locked}
    const remove=root.querySelector('button.link')
    function draw(){
      root.querySelector('[data-status]').textContent=active?'Включены на этом устройстве':'Выключены на этом устройстве'
      hint.textContent=needsInstall?'На iPhone с iOS 16.4 или новее откройте сайт в Safari, нажмите «Поделиться» → «На экран Домой». Откройте приложение с иконки и войдите снова при необходимости.':
        !supported?'Нужны HTTPS и браузер с поддержкой Web Push.':Notification.permission==='denied'?'Уведомления заблокированы. Разрешите их в настройках сайта и уведомлений устройства, затем откройте этот раздел снова.':
        !server.publicKey?'Администратору нужно добавить VAPID-ключи в Netlify.':active?'Система сможет показать уведомление, даже если вкладка закрыта.':'Нажмите кнопку и выберите «Разрешить» в запросе браузера.'
      remove.hidden=active || !server.endpoint
      control.textContent=active?'Отключить уведомления':'Включить уведомления'
      control.disabled=!active && (!supported || needsInstall || !server.publicKey || Notification.permission==='denied')
    }
    draw()
    options.onchange=async e=>{
      lock(true);error.textContent=''
      const next={...prefs,[e.target.name]:e.target.checked}
      try{await request('push/preferences',{prefs:next});prefs=next}
      catch(err){error.textContent=err.message;e.target.checked=prefs[e.target.name]}
      finally{lock(false);draw()}
    }
    control.onclick=remove.onclick=async(event)=>{
      lock(true);error.textContent=''
      try{
        if(active || event.currentTarget===remove){
          await request('push/disable',{});server.endpoint=null;active=false;await setChannel(reg,null)
          if(sub){await sub.unsubscribe();sub=null}
        }else{
          // Permission and subscribe must be initiated by a real button gesture on iOS.
          if(!ios && Notification.permission!=='granted' && await Notification.requestPermission()!=='granted'){
            throw Error('Разрешение не получено.')
          }
          if(sub && !sameKey(sub,server.publicKey)){await sub.unsubscribe();sub=null}
          sub ||= await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes(server.publicKey)})
          await setChannel(reg,server.channel)
          await request('push/enable',{subscription:sub.toJSON(),prefs});server.endpoint=sub.endpoint;active=true
        }
      }catch(err){error.textContent=err.message||'Проверьте системные разрешения и повторите.'}
      finally{lock(false);draw()}
    }
  }catch(error){panel.textContent=error.message}
}
