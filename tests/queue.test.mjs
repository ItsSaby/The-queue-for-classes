import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {cp,mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'
import net from 'node:net'
test('Два студента, одновременная запись, права, время и перезапуск',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'para-test-'))
  const source=fileURLToPath(new URL('../',import.meta.url))
  for(const f of ['server','core','schema.sql','auth.sql','public','migrations'])await cp(join(source,f),join(dir,f),{recursive:true})
  const socket=net.createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening')
  const port=socket.address().port;await new Promise(r=>socket.close(r))
  const base='http://localhost:'+port
  let child
  async function start(){child=spawn(process.execPath,['server/local.mjs'],{cwd:dir,env:{...process.env,PORT:String(port)},stdio:'ignore'})
    for(let i=0;i<80;i++){try{if((await fetch(base+'/api/state')).ok)return}catch{} await delay(50)}throw Error('Сервер не запустился')}
  async function stop(){if(child && child.exitCode===null){const ended=once(child,'exit');child.kill();await ended}}
  async function post(path,data,cookie=''){return fetch(base+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',cookie},body:JSON.stringify(data)})}
  let database
  try{
    await start()
    assert.equal((await fetch(base)).status,200)
    const a=await post('register',{name:'Администратор',login:'teacher',password:'test-password1'})
    assert.equal(a.status,200)
    const teacher=a.headers.get('set-cookie').split(';')[0]
    database=new DatabaseSync(join(dir,'data','para.sqlite'));database.prepare('UPDATE accounts SET admin=1 WHERE login=?').run('teacher')
    const register=async login=>{const r=await post('register',{name:login,login,password:'test-password2'});assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0]}
    const [one,two]=await Promise.all([register('student1'),register('student2')])
    const t=Date.now(),form={title:'NoSQL',opens:t-1000,starts:t+5000,ends:t+60000}
    assert.equal((await post('lesson',form,one)).status,403)
    const {id}=await(await post('lesson',form,teacher)).json()
    const joinQueue=c=>post('join',{lesson:id},c)
    const replies=await Promise.all([joinQueue(one),joinQueue(two),joinQueue(one)])
    assert.deepEqual(replies.map(x=>x.status),[200,200,200])
    const state=async cookie=>(await fetch(base+'/api/state',{headers:{cookie}})).json()
    const first=(await state(one)).entries
    assert.equal(first.length,2);assert.ok(first[0].ticket<first[1].ticket);assert.equal(first.filter(x=>x.mine).length,1)
    assert.equal((await joinQueue('')).status,401)
    const future=await(await post('lesson',{...form,opens:t+40000},teacher)).json()
    assert.equal((await post('join',{lesson:future.id},two)).status,409)
    const past=await(await post('lesson',{...form,opens:t-50000,starts:t-40000,ends:t-30000},teacher)).json()
    assert.equal((await post('join',{lesson:past.id},two)).status,409)
    assert.equal((await post('done',{lesson:id},one)).status,200)
    assert.equal((await post('roster',{lesson:id},two)).status,403)
    const people=(await(await post('roster',{lesson:id},teacher)).json()).people
    assert.ok(people.some(x=>x.ticket===null));const student=people.find(x=>x.name==='student1')
    assert.equal(student.done,1)
    assert.equal((await post('mark',{lesson:id,student:student.id,done:0},two)).status,403)
    assert.equal((await post('mark',{lesson:id,student:student.id,done:0},teacher)).status,200)
    await post('done',{lesson:id},one)
    await stop();await start()
    const after=await state(one);assert.equal(after.lessons.length,3);assert.equal(after.entries.length,2)
    assert.equal(after.entries.find(x=>x.mine).done,1);assert.equal(after.entries[0].ticket,first[0].ticket)
    assert.equal((await post('logout',{},one)).status,200)
    assert.equal((await state(one)).signedIn,false)
    assert.equal((await post('login',{login:'student1',password:'test-password2'})).status,200)
  }finally{database?.close();await stop();await rm(dir,{recursive:true,force:true})}
})
