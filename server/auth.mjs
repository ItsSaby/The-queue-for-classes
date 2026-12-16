import {settings,deviceId,deviceCookie} from './push-settings.mjs'
import {randomBytes,randomUUID,createHash,scrypt,timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'
import {queue,cleanName,insist,payload,fail,json} from '../core/queue.mjs'
const derive=promisify(scrypt)
const digest=x=>createHash('sha256').update(x).digest('hex')
const week=7*86400000
export async function api(req,db,ip='local'){
  try {
    const path=new URL(req.url).pathname
    const token=(req.headers.get('cookie')||'').match(/(?:^|;\s*)para_session=([0-9a-f]{64})(?:;|$)/)?.[1]
    const cookie=(v,age)=>'para_session='+v+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+age+(new URL(req.url).protocol==='https:'?'; Secure':'')
    if(req.method==='POST' && ['/api/logout','/api/register','/api/login'].includes(path)){
      const data=await payload(req)
      if(path==='/api/logout'){
        const actions=[]
        if(token) actions.push(['DELETE FROM sessions WHERE token=?',[digest(token)]])
        if(deviceCookie(req)) actions.push(['DELETE FROM push_devices WHERE id=?',[deviceId(deviceCookie(req))]])
        if(actions.length) await db.batch(actions)
        const res=json({ok:true});res.headers.set('Set-Cookie',cookie('',0));return res
      }
      const login=String(data.login || '').trim().toLowerCase()
      insist(/^[a-z0-9_.-]{3,40}$/.test(login),400,'Логин должен содержать от 3 до 40 латинских букв, цифр или знаков . _ -')
      insist(typeof data.password==='string' && data.password.length>=10 && data.password.length<=128,400,'Пароль должен содержать от 10 до 128 символов.')
      const t=Date.now()
      const [{count}]=await db.query(`INSERT INTO attempts VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET
        count=CASE WHEN until_ms<? THEN 1 ELSE count+1 END,
        until_ms=CASE WHEN until_ms<? THEN excluded.until_ms ELSE until_ms END RETURNING count`,[digest(ip),t+600000,t,t])
      insist(count<=60,429,'Слишком много попыток. Повторите через 10 минут.')
      let id
      if(path.endsWith('/register')){
        const name=cleanName(data.name)
        const salt=randomBytes(16).toString('hex'), hash=await derive(data.password,salt,64)
        id=randomUUID()
        try {await db.batch([['INSERT INTO profiles VALUES(?,?)',[id,name]],['INSERT INTO accounts(id,login,hash,salt) VALUES(?,?,?,?)',[id,login,hash.toString('hex'),salt]]])}
        catch(error){if(/unique/i.test(error.message)) insist(false,409,'Этот логин уже занят.');throw error}
      }else{
        const [account]=await db.query('SELECT * FROM accounts WHERE login=?',[login])
        const candidate=await derive(data.password,account?.salt || 'unavailable',64)
        insist(account && timingSafeEqual(candidate,Buffer.from(account.hash,'hex')),401,'Проверьте логин и пароль.')
        id=account.id
      }
      const secret=randomBytes(32).toString('hex')
      await db.batch([...(deviceCookie(req)?[['DELETE FROM push_devices WHERE id=? AND student<>?',[deviceId(deviceCookie(req)),id]]]:[]),['DELETE FROM sessions WHERE expires<?',[t]],['DELETE FROM attempts WHERE until_ms<?',[t]],['INSERT INTO sessions VALUES(?,?,?)',[digest(secret),id,t+week]]])
      const res=json({ok:true});res.headers.set('Set-Cookie',cookie(secret,week/1000));return res
    }
    const [identity]=token ? await db.query('SELECT a.id,a.admin FROM sessions s JOIN accounts a ON a.id=s.account WHERE token=? AND expires>?',[digest(token),Date.now()]) : []
    if(path.startsWith('/api/push/'))return await settings(req,db,identity)
    return await queue(req,db,identity,'portable')
  } catch(error){return fail(error)}
}
