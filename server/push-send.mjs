import webpush from 'web-push'
import {createHash,randomUUID} from 'node:crypto'
import {configuration,validateSubscription,channelId} from './push-settings.mjs'
const titles={approach:'🔔 Порядок',position:'Порядок · очередь',created:'Порядок — Новая пара!',rescheduled:'Порядок — Изменено время!',reminder:'Порядок — Скоро открытие!',opening:'Порядок — Запись открыта!',schedule:'⚠️ Изменение расписания'}
const openDate=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Almaty',day:'numeric',month:'long'})
const openTime=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Almaty',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
function message(j){
  const when=openDate.format(j.opens)+' в '+openTime.format(j.opens)
  let title=titles[j.kind],body
  if(j.kind==='notice'){title='Порядок · очередь';body=j.notice_body}
  else if(j.kind==='approach'){
    title=j.rank===1?'🔔 Порядок: вы следующие!':'📢 Перед вами два человека'
    body=j.title+(j.rank===1?' · Приготовьтесь к защите.':' · Ваша очередь приближается.')
  }else if(j.kind==='position')body=j.title+' · Ваше место в очереди: № '+j.rank+'.'
  else if(j.kind==='created')body='Добавлена новая пара: '+j.title+' 📚\n'+(j.opens>Date.now()?'Запись откроется '+when+'.':'Запись уже открыта.')
  else if(j.kind==='rescheduled')body='Изменено время открытия записи на пару '+j.title+'.\nНовое время: '+when+'.'
  else if(j.kind==='reminder')body='Через 15 минут откроется запись на пару '+j.title+'! 📚\nВремя открытия: '+openTime.format(j.opens)+'.'
  else if(j.kind==='opening')body='Открылась запись на пару '+j.title+'! Переходи и занимай своё место в очереди.'
  else body=j.title+' · Данные пары изменились. Проверьте расписание.'
  return {id:String(j.id),channel:channelId(j.device,j.student),title,body,lesson:j.lesson,tag:'para-'+j.lesson+'-'+(['position','approach'].includes(j.kind)?'queue':j.kind==='notice'?'notice-'+j.event:j.kind)}
}
export async function sendWebPush(sub,msg,ttl){
  return webpush.sendNotification(sub,JSON.stringify(msg),{
    vapidDetails:{subject:process.env.VAPID_SUBJECT,publicKey:process.env.VAPID_PUBLIC_KEY,privateKey:process.env.VAPID_PRIVATE_KEY},
    TTL:ttl,timeout:3500,urgency:'high',
    topic:createHash('sha256').update(msg.tag).digest('base64url').slice(0,32)
  })
}
async function deliver(db,id,claim,send){
  const [j]=await db.query(`SELECT j.*,d.endpoint,d.auth,d.p256dh,d.student,d.position,d.approach,d.schedule,d.opening,d.reminder,l.title,l.opens,l.ends,n.body AS notice_body,n.kind AS notice_kind,n.seen,n.offer,
    o.expires AS offer_expires,o.status AS offer_status,
    (SELECT rank FROM push_ranks WHERE lesson=j.lesson AND student=d.student) AS current_rank
    FROM push_jobs j JOIN push_devices d ON d.id=j.device JOIN lessons l ON l.id=j.lesson
    LEFT JOIN queue_notices n ON j.kind='notice' AND n.id=j.event AND n.student=d.student
    LEFT JOIN exchange_offers o ON o.id=n.offer
    WHERE j.id=? AND j.claim=?`,[id,claim])
  const discard=()=>db.query('DELETE FROM push_jobs WHERE id=? AND claim=?',[id,claim])
  const category={notice:'position',created:'opening',rescheduled:'schedule'}[j?.kind] || j?.kind
  if(!j || !j.endpoint || !j[category]){await discard();return}
  if(j.kind==='notice' && (!j.notice_body || j.seen || (j.notice_kind==='offered' &&
      (j.offer_expires<=Date.now() || j.offer_status!=='pending')))){await discard();return}
  const rankJob=['approach','position'].includes(j.kind)
  if((rankJob && j.rank!==j.current_rank) || (!['schedule','notice'].includes(j.kind) && Date.now()>=j.ends)
    || (j.kind==='reminder' && (Date.now()<j.opens-900000 || Date.now()>=j.opens-840000))
    || (j.kind==='opening' && j.opens>Date.now())){await discard();return}
  if(j.kind==='approach'){
    // The same logical transition is eligible on every device belonging to this student.
    await db.query('INSERT INTO push_milestones(student,lesson,rank,event) VALUES(?,?,?,?) ON CONFLICT DO NOTHING',[j.student,j.lesson,j.rank,j.event])
    const [m]=await db.query('SELECT event FROM push_milestones WHERE student=? AND lesson=? AND rank=?',[j.student,j.lesson,j.rank])
    if(m.event!==j.event){if(!j.position){await discard();return}j.kind='position'}
  }
  const sub={endpoint:j.endpoint,keys:{p256dh:j.p256dh,auth:j.auth}}
  try{
    validateSubscription(sub)
    const ttl=j.notice_kind==='offered'?Math.max(1,Math.ceil((j.offer_expires-Date.now())/1000)):j.kind==='reminder'?Math.max(1,Math.ceil((j.opens-840000-Date.now())/1000)):j.kind==='schedule'?3600:Math.max(1,Math.min(rankJob?120:600,Math.ceil((j.ends-Date.now())/1000)))
    await send(sub,message(j),ttl)
  }catch(error){
    if([404,410].includes(error.statusCode)){
      await db.query('DELETE FROM push_devices WHERE id=? AND endpoint=? AND auth=?',[j.device,j.endpoint,j.auth])
      await discard();return
    }
    if((error.statusCode && error.statusCode<500 && ![408,429].includes(error.statusCode)) || j.attempts>=8){
      console.warn('Push delivery rejected',{status:error.statusCode||0,attempts:j.attempts})
      await discard();return
    }
    const delay=Math.max(Math.min(3600,10*2**j.attempts),Number(error.headers?.['retry-after'])||0)
    await db.query("UPDATE push_jobs SET state='ready',available=?,claim=NULL WHERE id=? AND claim=?",[Date.now()+delay*1000,id,claim])
    return
  }
  await discard()
}
export async function dispatch(db,{send=sendWebPush,limit=12}={}){
  if(send===sendWebPush && !configuration())return 0
  const now=Date.now(),claim=randomUUID()
  await db.query('UPDATE push_openings SET reminder_due=-1 WHERE reminder_due BETWEEN ? AND ?',[now-59999,now])
  await db.query('UPDATE push_openings SET announced=1 WHERE announced=0 AND due<=? AND lesson IN(SELECT id FROM lessons WHERE ends>?)',[now,now])
  const batch=await db.query(`UPDATE push_jobs SET claim=?,state='sending',available=?,attempts=attempts+1
    WHERE id IN(SELECT id FROM push_jobs WHERE available<=? ORDER BY id LIMIT ?) RETURNING id`,[claim,now+90000,now,limit])
  for(let i=0;i<batch.length;i+=6)await Promise.all(batch.slice(i,i+6).map(j=>deliver(db,j.id,claim,send)))
  return batch.length
}
