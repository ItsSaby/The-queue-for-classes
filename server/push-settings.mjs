import {createHash,randomBytes,ECDH} from 'node:crypto'
import {insist,json,payload} from '../core/queue.mjs'
export const categories=['position','approach','opening','schedule','reminder']
export function deviceCookie(req){return (req.headers.get('cookie')||'').match(/(?:^|;\s*)para_device=([a-f0-9]{64})(?:;|$)/)?.[1]}
export const deviceId=token=>createHash('sha256').update(token).digest('hex')
export const channelId=(device,student)=>createHash('sha256').update(device+'|'+student).digest('hex')
export function configuration(env=process.env){
  return Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT)
}
export function validateSubscription(s){
  let u
  try{u=new URL(s?.endpoint)}catch{}
  const providers=['fcm.googleapis.com','updates.push.services.mozilla.com','push.apple.com','notify.windows.com','push.microsoft.com']
  insist(u && u.protocol==='https:' && !u.username && !u.password && !u.port && !u.hash && u.href.length<2048 &&
    providers.some(host=>u.hostname===host || u.hostname.endsWith('.'+host)),400,'Этот сервис push-доставки не поддерживается.')
  const key=s?.keys?.p256dh, auth=s?.keys?.auth
  let valid=false
  if(typeof key==='string' && /^[\w-]{87}$/.test(key)){
    const bytes=Buffer.from(key,'base64url')
    try{valid=bytes.length===65 && bytes[0]===4 && ECDH.convertKey(bytes,'prime256v1').equals(bytes)}catch{}
  }
  insist(valid && typeof auth==='string' && /^[\w-]{22}$/.test(auth),400,'Некорректные ключи подписки.')
  return [u.href,key,auth]
}
export async function settings(req,db,identity){
  insist(identity,401,'Сначала войдите в профиль.')
  const path=new URL(req.url).pathname.split('/').pop()
  let token=deviceCookie(req)
  if(req.method==='GET' && path==='settings'){
    const fresh=!token
    token ||= randomBytes(32).toString('hex')
    const [row]=await db.query('SELECT endpoint,position,approach,opening,schedule,reminder FROM push_devices WHERE id=? AND student=?',[deviceId(token),identity.id])
    const prefs=Object.fromEntries(categories.map(k=>[k,row?Boolean(row[k]):k!=='reminder']))
    const resp=json({channel:channelId(deviceId(token),identity.id),publicKey:configuration()?process.env.VAPID_PUBLIC_KEY:null,endpoint:row?.endpoint||null,prefs})
    if(fresh)resp.headers.set('Set-Cookie','para_device='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000'+(new URL(req.url).protocol==='https:'?'; Secure':''))
    return resp
  }
  insist(req.method==='POST' && ['enable','disable','preferences'].includes(path),405,'Метод не поддерживается.')
  const data=await payload(req)
  insist(token,409,'Откройте настройки уведомлений заново.')
  const id=deviceId(token)
  if(path==='disable'){
    await db.batch([['UPDATE push_devices SET endpoint=NULL,p256dh=NULL,auth=NULL WHERE id=? AND student=?',[id,identity.id]],
      ['DELETE FROM push_jobs WHERE device=? AND EXISTS(SELECT 1 FROM push_devices WHERE id=? AND student=? AND endpoint IS NULL)',[id,id,identity.id]]])
    return json({ok:true})
  }
  // Older clients send four flags. Preserve the device's reminder choice.
  if(data.prefs && typeof data.prefs==='object' && data.prefs.reminder===undefined){
    const [previous]=await db.query('SELECT reminder FROM push_devices WHERE id=? AND student=?',[id,identity.id])
    data.prefs.reminder=Boolean(previous?.reminder)
  }
  insist(categories.every(k=>typeof data.prefs?.[k]==='boolean'),400,'Проверьте выбранные категории.')
  const flags=categories.map(k=>Number(data.prefs[k]))
  if(path==='enable'){
    insist(configuration(),503,'Администратор ещё не настроил VAPID в Netlify.')
    const [endpoint,key,auth]=validateSubscription(data.subscription)
    await db.batch([
      // Browser storage or cookies may have been reset. A valid subscription carries both of its encryption keys.
      ['DELETE FROM push_devices WHERE endpoint=? AND p256dh=? AND auth=? AND id<>?',[endpoint,key,auth,id]],
      ['DELETE FROM push_devices WHERE id=? AND student<>?',[id,identity.id]],
      [`INSERT INTO push_devices(id,student,endpoint,p256dh,auth,enabled_at,position,approach,opening,schedule,reminder) VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET enabled_at=CASE WHEN push_devices.endpoint=excluded.endpoint THEN push_devices.enabled_at ELSE excluded.enabled_at END,
        endpoint=excluded.endpoint,p256dh=excluded.p256dh,auth=excluded.auth,position=excluded.position,approach=excluded.approach,
        opening=excluded.opening,schedule=excluded.schedule,reminder=excluded.reminder`,[id,identity.id,endpoint,key,auth,Date.now(),...flags]]
    ])
  }else{
    await db.batch([[`INSERT INTO push_devices(id,student,position,approach,opening,schedule,reminder) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET position=excluded.position,approach=excluded.approach,opening=excluded.opening,
      schedule=excluded.schedule,reminder=excluded.reminder WHERE push_devices.student=excluded.student`,[id,identity.id,...flags]],
      ...categories.filter(k=>!data.prefs[k]).map(k=>["DELETE FROM push_jobs WHERE device=? AND (kind=? OR (?='position' AND kind='notice') OR (?='opening' AND kind='created') OR (?='schedule' AND kind='rescheduled')) AND EXISTS(SELECT 1 FROM push_devices WHERE id=? AND student=?)",[id,k,k,k,k,id,identity.id]])])
  }
  return json({ok:true})
}
