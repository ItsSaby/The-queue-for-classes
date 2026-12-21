import {insist,json} from './queue.mjs'

const dbNow="round((julianday('now')-2440587.5)*86400000)"
export async function expireOffers(db){
  const due=await db.query("SELECT 1 FROM exchange_offers WHERE status='pending' AND expires<="+dbNow+" LIMIT 1")
  if(!due.length)return
  return db.query("UPDATE exchange_offers SET status='expired' WHERE status='pending' AND expires<="+dbNow)
}
export async function inbox(db,student){
  return db.query(`SELECT n.id,n.body,n.lesson,n.kind,n.offer,o.expires FROM queue_notices n
    LEFT JOIN exchange_offers o ON o.id=n.offer WHERE n.student=? AND n.seen=0 ORDER BY n.id DESC`,[student])
}
export async function exchangeAction(path,db,user,data){
  const lesson=String(data.lesson),student=user.id
  let rows
  if(path==='history'){
    insist(user.admin,403,'Только для администратора.')
    return json({history:await db.query(`SELECT h.id,h.at,h.kind,coalesce(l.title,h.lesson) AS lesson,
      p.name AS actor,q.name AS other,s.name AS sender,r.name AS recipient FROM queue_history h
      LEFT JOIN lessons l ON l.id=h.lesson LEFT JOIN profiles p ON p.id=h.actor LEFT JOIN profiles q ON q.id=h.other
      LEFT JOIN exchange_offers o ON o.id=h.offer LEFT JOIN profiles s ON s.id=o.sender LEFT JOIN profiles r ON r.id=o.recipient
      WHERE h.id<? ORDER BY h.id DESC LIMIT 50`,[Number(data.before)||Number.MAX_SAFE_INTEGER])})
  }
  if(path==='offer'){
    rows=await db.query(`INSERT INTO exchange_offers(id,lesson,sender,recipient,sender_slot,recipient_slot,sender_rank,recipient_rank,expires)
      SELECT ?,a.lesson,a.student,b.student,a.slot,b.slot,a.rank,b.rank,${dbNow}+300000
      FROM push_ranks a JOIN push_ranks b ON b.lesson=a.lesson JOIN lessons l ON l.id=a.lesson
      WHERE a.lesson=? AND a.student=? AND b.ticket=? AND a.student<>b.student AND a.rank=? AND b.rank=?
      AND l.ends>${dbNow} ON CONFLICT DO NOTHING RETURNING id`,
      [crypto.randomUUID(),lesson,student,data.ticket??null,data.mine??null,data.theirs??null])
  }else if(path==='accept'||path==='decline'){
    rows=await db.query(`UPDATE exchange_offers SET status=? WHERE id=? AND lesson=? AND recipient=?
      AND status='pending' AND expires>${dbNow} AND id IN(SELECT id FROM valid_exchanges)
      AND EXISTS(SELECT 1 FROM lessons WHERE id=? AND ends>${dbNow}) RETURNING id`,
      [path==='accept'?'accepted':'declined',String(data.offer),lesson,student,lesson])
  }else if(path==='absent'||path==='restore'){
    insist(user.admin,403,'Только для администратора.')
    const restore=path==='restore'
    rows=await db.query(`UPDATE entries SET no_show=?,status_actor=?,
      slot=CASE WHEN ?=1 THEN (SELECT max(slot)+1 FROM entries WHERE lesson=?) ELSE slot END
      WHERE lesson=? AND student=? AND done=0 AND no_show=? RETURNING ticket`,
      [restore?0:1,student,Number(restore),lesson,lesson,String(data.student),Number(restore)])
  }else if(path==='leave'){
    rows=await db.query('DELETE FROM entries WHERE lesson=? AND student=? AND done=0 AND no_show=0 RETURNING ticket',[lesson,student])
  }else if(path==='read-notice'){
    rows=await db.query("UPDATE queue_notices SET seen=1 WHERE student=? AND id=? AND kind<>'offered' RETURNING id",[student,data.id??null])
  }
  insist(rows?.length,409,'Действие уже недоступно. Обновите очередь и проверьте позиции.')
  return json({ok:true})
}
