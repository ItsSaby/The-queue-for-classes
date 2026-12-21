import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {createECDH,randomBytes,createHash} from 'node:crypto'
import {createClient} from '@libsql/client'
import webpush from 'web-push'
import {settings,deviceId} from '../server/push-settings.mjs'
import {dispatch} from '../server/push-send.mjs'
import {api} from '../server/auth.mjs'

const sqlFile=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8')
const migration=sqlFile('migrations/002_web_push.sql')
const scheduleMigration=sqlFile('migrations/003_schedule_notifications.sql')
const exchangeMigration=sqlFile('migrations/004_exchange.sql')
const flags={position:true,approach:true,opening:true,schedule:true}
const vapid=webpush.generateVAPIDKeys()
Object.assign(process.env,{VAPID_PUBLIC_KEY:vapid.publicKey,VAPID_PRIVATE_KEY:vapid.privateKey,VAPID_SUBJECT:'mailto:test@example.org'})
function fixture(){
  const s=new DatabaseSync(':memory:');s.exec(sqlFile('schema.sql')+sqlFile('auth.sql')+migration+scheduleMigration+exchangeMigration)
  const db={query:(q,a=[])=>s.prepare(q).all(...a),batch(list){s.exec('BEGIN');try{const rows=list.map(([q,a])=>this.query(q,a));s.exec('COMMIT');return rows}catch(e){s.exec('ROLLBACK');throw e}}}
  for(const id of ['A','B','C','D','E','X'])db.query('INSERT INTO profiles VALUES(?,?)',[id,'Студент '+id])
  const calls=[]
  const send=async(sub,msg)=>{calls.push({endpoint:sub.endpoint,...msg})}
  const run=(transport=send)=>dispatch(db,{send:transport,limit:100})
  const now=Date.now()
  const lesson=(id,opens=now-5000)=>db.query('INSERT INTO lessons VALUES(?,?,?,?,?)',[id,'NoSQL',now+60000,now+3600000,opens])
  const join=(id,student)=>db.query('INSERT INTO entries(lesson,student) VALUES(?,?) ON CONFLICT DO NOTHING',[id,student])
  const mark=(id,student,done)=>db.query('UPDATE entries SET done=? WHERE lesson=? AND student=?',[done,id,student])
  async function device(student,prefs=flags){
    const token=randomBytes(32).toString('hex'),key=createECDH('prime256v1');key.generateKeys()
    const sub={endpoint:'https://fcm.googleapis.com/fcm/send/'+randomBytes(12).toString('hex'),keys:{p256dh:key.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}}
    const call=(action,data)=>settings(new Request('https://example.org/api/push/'+action,{method:data?'POST':'GET',headers:{cookie:'para_device='+token,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined}),db,{id:student})
    await call('enable',{subscription:sub,prefs})
    return {token,id:deviceId(token),sub,call}
  }
  return {s,db,calls,run,device,lesson,join,mark}
}
test('Позиции, два устройства, приватность и однократные пороги при возврате студента',async()=>{
  const f=fixture();f.lesson('q')
  const prefs={...flags,opening:false}
  await f.device('D',prefs);await f.device('D',prefs);await f.device('X',prefs)
  for(const x of 'ABCD')f.join('q',x)
  await f.run();assert.equal(f.calls.length,0)
  f.mark('q','A',1)
  await Promise.all([f.run(),f.run()]);assert.equal(f.calls.length,2)
  assert.ok(f.calls.every(x=>x.title.includes('два') && x.lesson==='q'))
  f.mark('q','A',1);f.join('q','D');await f.run();assert.equal(f.calls.length,2)
  f.mark('q','B',1);await f.run();assert.ok(f.calls.slice(-2).every(x=>x.body.includes('№ 2')))
  f.mark('q','C',1);await f.run();assert.ok(f.calls.slice(-2).every(x=>x.title.includes('следующие')))
  f.mark('q','C',0);await f.run();f.mark('q','C',1);await f.run()
  assert.equal(f.calls.filter(x=>x.title.includes('следующие')).length,2)
  assert.equal(new Set(f.calls.map(x=>x.endpoint)).size,2)
})
test('Настройки устройства, отмена подписки, перенос и повторное сохранение без изменений',async()=>{
  const f=fixture();f.lesson('q')
  const a=await f.device('B',{...flags,opening:false}),b=await f.device('B',{...flags,schedule:false,opening:false})
  await f.device('X',{...flags,opening:false})
  f.join('q','A');f.join('q','B')
  f.db.query("UPDATE lessons SET title='Новое время' WHERE id='q'")
  f.db.query("UPDATE lessons SET title='Новое время' WHERE id='q'")
  await f.run();assert.deepEqual(f.calls.map(x=>x.endpoint),[a.sub.endpoint])
  f.mark('q','A',1)
  await a.call('disable',{});await b.call('preferences',{prefs:{...flags,approach:false,position:false}})
  await f.run();assert.equal(f.calls.length,1)
  assert.equal((await (await a.call('settings')).json()).endpoint,null)
})
test('Планировщик открывает запись без запросов студентов и не рассылает историю',async()=>{
  const f=fixture();const a=await f.device('B');await f.device('X',{...flags,opening:false})
  f.lesson('future',Date.now()+60000);await f.run();assert.deepEqual(f.calls.map(x=>x.title),['Порядок — Новая пара!'])
  f.db.query('UPDATE lessons SET opens=? WHERE id=?',[Date.now(), 'future'])
  await f.run();await f.run();assert.deepEqual(f.calls.filter(x=>x.title.endsWith('Запись открыта!')).map(x=>x.endpoint),[a.sub.endpoint])
  const before=f.calls.length
  await f.device('C');await f.run();assert.equal(f.calls.length,before)
  f.lesson('already',Date.now()-1000);await f.run();const n=f.calls.length
  f.s.exec(migration);await f.run();assert.equal(f.calls.length,n)
})
test('Устаревшая позиция отменяется, временная ошибка повторяется, 410 очищает устройство',async()=>{
  const f=fixture();f.lesson('q');const a=await f.device('D',{...flags,opening:false});for(const x of 'ABCD')f.join('q',x)
  f.mark('q','A',1);f.mark('q','B',1)
  const ids=[];await f.run(async(sub,msg)=>{ids.push(msg.id);throw Object.assign(Error(),{statusCode:503})})
  await f.run();assert.equal(f.calls.length,0)
  f.db.query('UPDATE push_jobs SET available=0')
  await f.run();assert.deepEqual(f.calls.map(x=>x.id),ids);assert.ok(f.calls[0].body.includes('№ 2'))
  f.mark('q','C',1);await f.run(async()=>{throw Object.assign(Error(),{statusCode:410})})
  assert.equal((await(await a.call('settings')).json()).endpoint,null);await f.run();assert.equal(f.db.query('SELECT * FROM push_jobs').length,0)
})
test('Выход выключает один браузер; вход и операции подписки требуют правильной сессии',async()=>{
  const f=fixture(),a=await f.device('B'),b=await f.device('B')
  await assert.rejects(()=>settings(new Request('https://example.org/api/push/settings'),f.db,null),/войдите/i)
  await assert.rejects(()=>a.call('enable',{subscription:{...a.sub,endpoint:'https://localhost/send'},prefs:flags}),/не поддерживается/)
  const sid='a'.repeat(64)
  f.db.query('INSERT INTO accounts VALUES(?,?,?,?,0)',['B','test','hash','salt'])
  f.db.query('INSERT INTO sessions VALUES(?,?,?)',[createHash('sha256').update(sid).digest('hex'),'B',Date.now()+10000])
  const r=await api(new Request('https://example.org/api/logout',{method:'POST',headers:{'Content-Type':'application/json',cookie:'para_device='+a.token+'; para_session='+sid},body:'{}'}),f.db)
  assert.equal(r.status,200);assert.equal((await(await a.call('settings')).json()).endpoint,null)
  assert.equal((await(await b.call('settings')).json()).endpoint,b.sub.endpoint)
})
test('SDK создаёт шифрованный запрос Web Push с подписью VAPID; миграция работает в libSQL',async()=>{
  const client=createClient({url:':memory:'})
  try{
    await client.executeMultiple(sqlFile('schema.sql')+sqlFile('auth.sql'))
    await client.execute("INSERT INTO profiles VALUES('old','До миграции')")
    await client.executeMultiple('BEGIN IMMEDIATE;'+migration+'COMMIT;')
    assert.equal((await client.execute('SELECT count(*) AS n FROM profiles')).rows[0].n,1)
    await client.executeMultiple(migration)
    await client.executeMultiple(scheduleMigration)
    await client.executeMultiple(exchangeMigration)
  }finally{client.close()}
  const f=fixture();const {sub}=await f.device('A')
  const req=webpush.generateRequestDetails(sub,'Проверка',{vapidDetails:{...vapid,subject:'mailto:test@example.org'}})
  assert.equal(req.headers['Content-Encoding'],'aes128gcm');assert.match(req.headers.Authorization,/^vapid /)
  assert.ok(Buffer.isBuffer(req.body));assert.ok(!req.body.includes(Buffer.from('Проверка')))
})

test('Последний перенос заменяет оба срока. Напоминание и открытие независимы и однократны',async t=>{
  const f=fixture(),minute=60000,base=Date.now()
  const a=await f.device('A',{...flags,reminder:true})
  const b=await f.device('B',{...flags,opening:false,schedule:false,reminder:true})
  const muted=await f.device('C');await muted.call('disable',{})
  f.lesson('q',base+20*minute)
  await f.run();assert.deepEqual(f.calls.map(x=>x.endpoint),[a.sub.endpoint])
  assert.match(f.calls[0].body,/NoSQL.*📚\nЗапись откроется/s)
  f.db.query("UPDATE lessons SET title='Документы' WHERE id='q'")
  await f.run();assert.equal(f.calls.length,1)
  const move=opens=>f.db.query("UPDATE lessons SET opens=? WHERE id='q'",[opens])
  move(base+30*minute);move(base+40*minute);move(base+40*minute)
  await f.run()
  assert.deepEqual(f.calls.map(x=>x.title),['Порядок — Новая пара!','Порядок — Изменено время!'])
  const local=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Almaty',hour:'2-digit',minute:'2-digit'}).format(base+40*minute)
  assert.ok(f.calls[1].body.includes(local))
  const clock=t.mock.method(Date,'now',()=>base+20*minute)
  await f.run();assert.equal(f.calls.length,2)
  clock.mock.mockImplementation(()=>base+25*minute)
  await Promise.all([f.run(),f.run()]);await f.run()
  const reminders=f.calls.filter(x=>x.title.endsWith('Скоро открытие!'))
  assert.deepEqual(reminders.map(x=>x.endpoint).sort(),[a.sub.endpoint,b.sub.endpoint].sort())
  clock.mock.mockImplementation(()=>base+40*minute)
  await Promise.all([f.run(),f.run()]);await f.run()
  assert.deepEqual(f.calls.filter(x=>x.title.endsWith('Запись открыта!')).map(x=>x.endpoint),[a.sub.endpoint])
})
test('Короткий срок не создаёт напоминание, удаление очищает очередь и сохраняет подписки',async()=>{
  const f=fixture();await f.device('A',{...flags,reminder:true})
  f.lesson('q',Date.now()+60000)
  assert.equal(f.db.query('SELECT reminder_due FROM push_openings')[0].reminder_due,null)
  f.db.query('UPDATE lessons SET opens=?',[Date.now()+1800000])
  f.db.query('UPDATE lessons SET opens=?',[Date.now()+10000])
  assert.equal(f.db.query('SELECT reminder_due FROM push_openings')[0].reminder_due,null)
  f.join('q','A')
  f.db.query("DELETE FROM lessons WHERE id='q'")
  await f.run();assert.equal(f.calls.length,0)
  for(const table of ['push_openings','push_jobs','push_events','push_milestones','entries'])assert.equal(f.db.query('SELECT * FROM '+table).length,0)
  assert.equal(f.db.query('SELECT * FROM push_devices').length,1)
})

test('Перенос между захватом задания открытия и отправкой отменяет старый срок',async()=>{
  const f=fixture()
  await f.device('A')
  f.lesson('q',Date.now()-500)
  const query=f.db.query
  let moved=false
  f.db.query=(sql,args)=>{
    if(!moved && sql.startsWith('SELECT j.*')){
      moved=true
      query("UPDATE lessons SET opens=? WHERE id='q'",[Date.now()+1200000])
    }
    return query(sql,args)
  }
  await f.run();await f.run()
  assert.equal(moved,true)
  assert.equal(f.calls.filter(x=>x.title.endsWith('Запись открыта!')).length,0)
  assert.equal(query("SELECT count(*) AS n FROM push_jobs WHERE kind='opening'")[0].n,1)
  query("UPDATE lessons SET opens=? WHERE id='q'",[Date.now()-100])
  await f.run();await f.run()
  assert.equal(f.calls.filter(x=>x.title.endsWith('Запись открыта!')).length,1)
})
