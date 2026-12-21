import {exchangeAction,expireOffers,inbox} from './exchange.mjs'
export class Problem extends Error {
  constructor(status, message) { super(message); this.status = status }
}
export function insist(condition, status, message) {
  if (!condition) throw new Problem(status, message)
}
export function cleanName(value, max=64) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g,' ') : ''
  insist(name.length >= 2 && name.length <= max, 400, 'Проверьте длину названия или имени.')
  return name
}
export function json(data, status=200) {
  return Response.json(data, {status, headers:{'Cache-Control':'private, no-store'}})
}
export function fail(error) {
  if (!(error instanceof Problem)) console.error('Queue request failed', error.name, error.code || '')
  return json({error: error instanceof Problem ? error.message : 'Сервис временно недоступен. Попробуйте ещё раз.'},error.status || 500)
}
export async function payload(req) {
  insist(req.headers.get('Content-Type')?.split(';')[0] === 'application/json',415,'Ожидается JSON.')
  const origin = req.headers.get('Origin')
  insist(!origin || origin === new URL(req.url).origin,403,'Проверьте адрес сайта.')
  const raw = await req.text()
  insist(raw.length<=6000,413,'Слишком длинный запрос.')
  let data
  try { data=JSON.parse(raw) } catch {}
  insist(data && typeof data==='object' && !Array.isArray(data),400,'Проверьте данные формы.')
  return data
}
// db.query returns rows for SELECT and statements with RETURNING.
export async function queue(req, db, identity, mode) {
  const path = new URL(req.url).pathname.replace(/^\/api\//,'')
  const user = identity ? (await db.query('SELECT id,name FROM profiles WHERE id=?',[identity.id]))[0] : null
  const admin = Boolean(identity?.admin)
  const now=Date.now()
  if(user)await expireOffers(db)
  if(req.method==='GET' && path==='state'){
    const lessons=await db.query('SELECT * FROM lessons ORDER BY starts,id')
    const entries=user ? await db.query(`SELECT e.ticket,e.lesson,p.name,e.done,e.no_show,CASE WHEN e.no_show=1 THEN 'no_show' WHEN e.done=1 THEN 'completed' ELSE 'waiting' END AS status,e.student=? AS mine FROM entries e JOIN profiles p ON p.id=e.student ORDER BY e.slot,e.ticket`,[identity.id]) : []
    return json({mode, signedIn:!!identity, admin, user:user?.name || null, lessons, entries, notices:user?await inbox(db,identity.id):[], now})
  }
  insist(req.method==='POST',405,'Метод не поддерживается.')
  insist(identity,401,'Войдите, чтобы продолжить.')
  const data=await payload(req)
  if(path==='profile'){
    await db.query('INSERT INTO profiles(id,name) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name',[identity.id,cleanName(data.name)])
    return json({ok:true})
  }
  insist(user,403,'Сначала укажите имя в профиле.')
  if(['history','offer','accept','decline','absent','restore','leave','read-notice'].includes(path)){
    return exchangeAction(path,db,identity,data)
  }
  if(path==='lesson' || path==='edit-lesson'){
    insist(admin,403,'Доступно администратору.')
    const {starts,ends,opens}=data
    insist([starts,ends,opens].every(x=>Number.isSafeInteger(x)&&x>0&&x<4102444800000) && ends>starts && opens<ends,400,'Проверьте время открытия, начала и окончания.')
    if(path==='edit-lesson'){
      const result=await db.query('UPDATE lessons SET title=?,starts=?,ends=?,opens=? WHERE id=? RETURNING id',[cleanName(data.title,100),starts,ends,opens,String(data.lesson)])
      insist(result.length,404,'Пара не найдена.')
      return json({ok:true,id:result[0].id})
    }
    const id=crypto.randomUUID()
    await db.query('INSERT INTO lessons VALUES(?,?,?,?,?)',[id,cleanName(data.title,100),starts,ends,opens])
    return json({ok:true,id},201)
  }
  const lesson=(await db.query('SELECT * FROM lessons WHERE id=?',[String(data.lesson)]))[0]
  insist(lesson,404,'Пара не найдена.')
  if(path==='delete-lesson'){
    insist(admin,403,'Доступно администратору.')
    await db.query('DELETE FROM lessons WHERE id=?',[lesson.id])
    return json({ok:true})
  }
  if(path==='roster'){
    insist(admin,403,'Доступно администратору.')
    return json({people:await db.query('SELECT p.id,p.name,e.done,e.no_show,e.ticket FROM profiles p LEFT JOIN entries e ON e.student=p.id AND e.lesson=? ORDER BY p.name,p.id',[lesson.id])})
  }
  if(path==='join'){
    // A single write decides both admission time and ticket order in the shared database.
    const rows=await db.query(`INSERT INTO entries(lesson,student)
      SELECT id,? FROM lessons WHERE id=? AND opens<=(julianday('now')-2440587.5)*86400000 AND ends>(julianday('now')-2440587.5)*86400000
      ON CONFLICT(lesson,student) DO NOTHING RETURNING ticket`,[identity.id,lesson.id])
    if(!rows.length){
      const existing=await db.query('SELECT ticket,no_show FROM entries WHERE lesson=? AND student=?',[lesson.id,identity.id])
      insist(!existing[0]?.no_show,409,'После неявки запись восстанавливает администратор.')
      insist(existing.length,409,'Запись на эту пару сейчас закрыта.')
    }
  }else if(path==='done'){
    const rows=await db.query('UPDATE entries SET done=1 WHERE lesson=? AND student=? AND no_show=0 RETURNING ticket',[lesson.id,identity.id])
    insist(rows.length,409,'Сначала запишитесь на пару.')
  }else if(path==='mark'){
    insist(admin,403,'Доступно администратору.')
    insist(typeof data.student==='string' && [0,1].includes(data.done),400,'Проверьте статус.')
    const rows=await db.query(`INSERT INTO entries(lesson,student,done) SELECT ?,id,? FROM profiles WHERE id=?
      AND (?=1 OR EXISTS(SELECT 1 FROM entries WHERE lesson=? AND student=?))
      ON CONFLICT(lesson,student) DO UPDATE SET done=excluded.done WHERE entries.no_show=0 RETURNING ticket`,[lesson.id,data.done,data.student,data.done,lesson.id,data.student])
    insist(rows.length,409,'У студента нет записи на эту пару.')
  }else throw new Problem(404,'Страница не найдена.')
  return json({ok:true})
}
