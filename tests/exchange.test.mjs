import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createClient} from '@libsql/client'
import {queue} from '../core/queue.mjs'
import {dispatch} from '../server/push-send.mjs'
import {createECDH,randomBytes} from 'node:crypto'

const sqlFile=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8')
async function setup(t){
  const client=createClient({url:':memory:'})
  t.after(()=>client.close())
  const db={async query(sql,args=[]){return (await client.execute({sql,args})).rows}}
  for(const file of ['schema.sql','auth.sql','migrations/002_web_push.sql','migrations/003_schedule_notifications.sql'])await client.executeMultiple(sqlFile(file))
  for(const id of ['A','B','C','D','admin'])await db.query('INSERT INTO profiles VALUES(?,?)',[id,'Студент '+id])
  await db.query("INSERT INTO lessons VALUES('q','NoSQL',?,?,?)",[Date.now(),Date.now()+3600000,Date.now()-1000])
  for(const id of ['A','B','C','D'])await db.query("INSERT INTO entries(lesson,student) VALUES('q',?)",[id])
  await client.executeMultiple(sqlFile('migrations/004_exchange.sql'))
  const act=async(user,path,data={})=>{
    const req=new Request('https://example.org/api/'+path,path==='state'?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({lesson:'q',...data})})
    return (await queue(req,db,user?{id:user,admin:user==='admin'}:null,'portable')).json()
  }
  const order=async()=>(await db.query("SELECT student FROM push_ranks WHERE lesson='q' ORDER BY rank")).map(x=>x.student).join('')
  const offer=async(sender,recipient)=>{
    const [a,b]=await Promise.all([sender,recipient].map(async id=>(await db.query('SELECT * FROM push_ranks WHERE student=?',[id]))[0]))
    await act(sender,'offer',{ticket:b.ticket,mine:a.rank,theirs:b.rank})
    return (await db.query("SELECT id FROM exchange_offers WHERE sender=? AND recipient=? AND status='pending'",[sender,recipient]))[0].id
  }
  return {db,act,order,offer}
}
test('Обмен сохраняет билеты и очередь; два конфликтующих принятия выигрывают только один раз',async t=>{
  const {act,db,offer,order}=await setup(t)
  const original=await db.query('SELECT ticket,student FROM entries ORDER BY ticket')
  const ac=await offer('A','C'),bc=await offer('B','C')
  await assert.rejects(()=>offer('A','C'),{status:409})
  await assert.rejects(()=>act('D','accept',{offer:ac}),{status:409})
  const result=await Promise.allSettled([act('C','accept',{offer:ac}),act('C','accept',{offer:bc})])
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(await order(),result[0].status==='fulfilled'?'CBAD':'ACBD')
  assert.deepEqual(await db.query('SELECT ticket,student FROM entries ORDER BY ticket'),original)
  assert.deepEqual((await db.query('SELECT status FROM exchange_offers ORDER BY status')).map(x=>x.status),['accepted','cancelled'])
  assert.equal((await act('C','state')).notices.filter(n=>n.kind==='accepted').length,1)
  assert.equal((await act('D','state')).notices.length,0)
  await assert.rejects(()=>act('A','history'),{status:403})
  const history=(await act('admin','history')).history
  for(const kind of ['offered','accepted','exchanged'])assert.ok(history.some(h=>h.kind===kind))
})
test('Отказ, самообмен, другая пара и истечение пяти минут',async t=>{
  const {act,db,offer,order}=await setup(t)
  for(const data of [{ticket:1,mine:1,theirs:1},{ticket:2,mine:1,theirs:2,lesson:'other'},{ticket:2,mine:2,theirs:1}]){
    await assert.rejects(()=>act('A','offer',data),{status:409})
  }
  const id=await offer('C','A');await act('A','decline',{offer:id})
  assert.equal(await order(),'ABCD');assert.ok((await act('C','state')).notices.some(n=>n.kind==='declined'))
  const second=await offer('C','A')
  const [{expires}]=await db.query('SELECT expires FROM exchange_offers WHERE id=?',[second])
  assert.ok(Math.abs(expires-Date.now()-300000)<2000)
  await db.query('UPDATE exchange_offers SET expires=? WHERE id=?',[Date.now()-1,second])
  await assert.rejects(()=>act('A','accept',{offer:second}),{status:409})
  await act('C','state')
  assert.equal((await db.query("SELECT count(*) n FROM queue_history WHERE kind='expired'"))[0].n,1)
  assert.ok((await act('A','state')).notices.some(n=>n.kind==='expired'))
})
test('Выход, защита и сдвиг позиций отменяют предложения',async t=>{
  const {act,db,offer,order}=await setup(t)
  let id=await offer('C','B');await act('A','leave')
  await assert.rejects(()=>act('B','accept',{offer:id}),{status:409})
  id=await offer('B','D');await act('B','leave');await act('B','join')
  await assert.rejects(()=>act('D','accept',{offer:id}),{status:409})
  id=await offer('C','D');await act('D','done')
  await assert.rejects(()=>act('D','accept',{offer:id}),{status:409})
  const [{ticket}]=await db.query("SELECT ticket FROM entries WHERE student='D'")
  await assert.rejects(()=>act('C','offer',{ticket,mine:1,theirs:2}),{status:409})
  assert.equal(await order(),'CB')
})
test('Неявка, восстановление в хвост и адресный Push через существующий диспетчер',async t=>{
  const {act,db,offer,order}=await setup(t)
  const key=createECDH('prime256v1');key.generateKeys()
  for(const student of ['A','B','C'])await db.query('INSERT INTO push_devices(id,student,endpoint,p256dh,auth,position,approach,opening) VALUES(?,?,?,?,?,?,0,0)',
    [student,student,'https://fcm.googleapis.com/fcm/send/'+student,key.getPublicKey().toString('base64url'),randomBytes(16).toString('base64url'),Number(student!=='C')])
  const pushed=[]
  const drain=()=>dispatch(db,{send:async(s,m)=>pushed.push([s.endpoint.slice(-1),m.body])})
  const id=await offer('C','A');await drain()
  assert.ok(pushed.some(([u,msg])=>u==='A'&&msg.includes('предлагает')))
  await assert.rejects(()=>act('C','absent',{student:'A'}),{status:403})
  await act('admin','absent',{student:'A'})
  assert.equal(await order(),'BCD')
  await assert.rejects(()=>act('A','done'),{status:409})
  await assert.rejects(()=>act('C','offer',{ticket:1,mine:2,theirs:1}),{status:409})
  await assert.rejects(()=>act('A','accept',{offer:id}),{status:409})
  assert.ok((await act('A','state')).notices.some(n=>n.kind==='no_show'))
  await drain();await drain()
  assert.equal(pushed.filter(([u,msg])=>u==='A'&&msg.includes('неявка')).length,1)
  assert.ok(pushed.every(([u])=>u!=='C'))
  await act('admin','restore',{student:'A'});assert.equal(await order(),'BCDA')
  await act('A','done');assert.equal(await order(),'BCD')
  assert.equal((await db.query('SELECT count(*) n FROM entries'))[0].n,4)
  const history=(await act('admin','history')).history
  assert.deepEqual(history.filter(x=>['no_show','restored'].includes(x.kind)).map(x=>[x.kind,x.actor,x.other]),[
    ['restored','Студент admin','Студент A'],['no_show','Студент admin','Студент A']])
})
