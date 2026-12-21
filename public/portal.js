import {openNotifications,forgetBrowserSubscription,reconcileSignedInDevice} from './push-ui.js'
let linkedLesson=new URL(location.href).searchParams.get('lesson')
const $=s=>document.querySelector(s)
const previous=new WeakMap()
function paint(el,html){if(previous.get(el)!==html){el.innerHTML=html;previous.set(el,html)}}
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const paths={calendar:'M4 6h16v15H4z M8 3v6 M16 3v6 M4 11h16',user:'M16 7a4 4 0 1 1-8 0a4 4 0 0 1 8 0 M4 21a8 8 0 0 1 16 0',plus:'M12 4v16 M4 12h16',chevron:'m9 5 7 7-7 7',book:'M3 4c4-1 6 0 9 2 3-2 5-3 9-2v14c-4-1-6 0-9 2-3-2-5-3-9-2z M12 6v14',ticket:'M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4z M15 7v2 M15 11v2 M15 15v2'}
function icon(key){return '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><path d="'+paths[key]+'"/></svg>'}
document.querySelectorAll('[data-icon]').forEach(el=>el.outerHTML=icon(el.dataset.icon))
const zone='Asia/Almaty', offset=5*3600000
const fmt=(t,options)=>new Intl.DateTimeFormat('ru-RU',{timeZone:zone,...options}).format(new Date(t))
const key=t=>new Date(t+offset).toISOString().slice(0,10)
const date=t=>fmt(t,{day:'numeric',month:'long',year:'numeric'})
const clock=t=>fmt(t,{hour:'2-digit',minute:'2-digit',hour12:false})
const when=t=>date(t)+' · '+clock(t)
let state={lessons:[],entries:[],mode:'',admin:false},ready=false,clockDelta=0,stamp=0,mode='all',period='upcoming',day='',month=key(Date.now()).slice(0,7),demo=null,dialogMode='',selected='',busy=false,lastError=''
const now=()=>Date.now()+clockDelta
const model=()=>demo||state
const rows=id=>model().entries.filter(x=>x.lesson===id)
const mine=id=>rows(id).find(x=>x.mine)
const button=(act,label,cls='primary',args='')=>'<button class="'+cls+'" data-act="'+act+'" '+args+'>'+label+'</button>'
const status=l=>now()<l.opens?'Запись с '+fmt(l.opens,{day:'2-digit',month:'2-digit'})+' · '+clock(l.opens):now()>=l.ends?'Запись закрыта':'Запись открыта'
const isOpen=l=>now()>=l.opens&&now()<l.ends
const toast=msg=>{const el=$('#toast');el.textContent=msg;el.style.display='block';clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.style.display='none',4300)}
async function request(path,data){
  const r=await fetch('/api/'+path,data===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  let out;try{out=await r.json()}catch{throw Error('Не удалось связаться с сервером.')}
  if(!r.ok)throw Error(out.error||'Не удалось сохранить изменения.')
  return out
}
async function refresh(){
  const seq=++stamp
  try{const data=await request('state');if(seq!==stamp)return
    if(data.signedIn && !state.signedIn)reconcileSignedInDevice(request).catch(()=>{})
    state=data;clockDelta=data.now-Date.now();ready=true;lastError='';render()
    if(linkedLesson && !dialogMode){
      const target=state.lessons.find(l=>l.id===linkedLesson)
      if(target){selected=target.id;period=target.ends>now()?'upcoming':'past';detail()}
      else toast('Пара недоступна в текущем расписании.')
      linkedLesson=null
    }else if(dialogMode==='detail')detail()
  }catch(error){if(seq!==stamp)return;lastError=error.message;render()}
}
function shiftMonth(n){const t=new Date(month+'-01T12:00:00Z');t.setUTCMonth(t.getUTCMonth()+n);month=t.toISOString().slice(0,7);calendar()}
function calendar(){
  $('#month').textContent=fmt(Date.parse(month+'-01T12:00:00Z'),{month:'long',year:'numeric'}).replace(' г.','')
  const start=new Date(month+'-01T12:00:00Z'),count=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0)).getUTCDate()
  const used=new Set(model().lessons.filter(l=>mode!=='mine'||mine(l.id)).map(l=>key(l.starts)))
  let html='Пн Вт Ср Чт Пт Сб Вс'.split(' ').map(d=>'<span class="dow">'+d+'</span>').join('')+'<span></span>'.repeat((start.getUTCDay()+6)%7)
  for(let n=1;n<=count;n++){const k=month+'-'+String(n).padStart(2,'0')
    html+='<button aria-label="'+k+(used.has(k)?', есть пара':'')+'" aria-pressed="'+(day===k)+'" data-day="'+k+'" class="day '+(key(now())===k?'today ':'')+(day===k?'sel ':'')+(used.has(k)?'has':'')+'">'+n+'</button>'
  }paint($('#days'),html)
}
function empty(title,copy,actions=''){return '<div class="empty"><span class="empty-icon">'+icon('ticket')+'</span><h3>'+title+'</h3><p>'+copy+'</p>'+actions+'</div>'}
function noticeRows(lesson){
  return (state.notices||[]).filter(n=>(!lesson||n.lesson===lesson) && (n.kind!=='offered'||n.expires>now())).map(n=>{
    const args='data-offer="'+esc(n.offer)+'" data-lesson="'+esc(n.lesson)+'" data-id="'+n.id+'"'
    const controls=n.kind==='offered'?button('accept','Принять','soft',args)+button('decline','Отклонить','link',args):button('read-notice','Прочитано','link',args)
    return '<div class="note"><p>'+esc(n.body)+'</p>'+controls+'</div>'
  }).join('')
}
function render(){
  const m=model()
  $('#today').innerHTML=icon('calendar')+'<span>'+fmt(now(),{weekday:'long',day:'numeric',month:'long'})+'</span>'
  $('#account span').textContent=state.user||(state.signedIn?'Регистрация':'Войти')
  paint($('#inbox'),demo?'':noticeRows())
  $('#history').hidden=!state.admin||!!demo
  $('#newLesson').hidden=!state.admin||!!demo
  $('#sectionTitle').textContent=mode==='mine'?'Мои записи':'Расписание пар'
  $('#dateClear').hidden=!day
  document.querySelectorAll('.nav').forEach(b=>b.classList.toggle('active',b.dataset.act===mode))
  document.querySelectorAll('.tab').forEach(b=>b.classList.toggle('active',b.dataset.period===period))
  calendar()
  const visible=m.lessons.filter(l=>(period==='past'?l.ends<=now():l.ends>now())&&(!day||key(l.starts)===day)&&(mode!=='mine'||mine(l.id))).sort((a,b)=>period==='past'?b.starts-a.starts:a.starts-b.starts)
  let html=demo?'<div class="banner">Пример расписания '+button('exitdemo','Выйти из примера','')+'</div>':''
  if(lastError&&!demo)html+='<div class="banner" role="alert">'+esc(lastError)+button('retry','Повторить','')+'</div>'
  if(!ready&&!demo){$('#list').innerHTML=html+(lastError?'':'<p class="loading">Загружаем расписание…</p>');return}
  if(!visible.length){
    if(day)html+=empty('На эту дату пар нет',date(Date.parse(day+'T12:00:00Z')),button('clear','Все даты','soft'))
    else if(mode==='mine')html+=empty('Записей пока нет','Здесь появятся пары, на которые ты запишешься.',button('all','Выбрать пару','soft'))
    else if(period==='past')html+=empty('Завершённых пар пока нет','После окончания пары здесь останутся очередь и результаты защиты.')
    else html+=empty('Пока нет предстоящих пар',state.admin?'Добавь первую пару и укажи, когда студентам откроется запись.':'Когда администратор добавит пару, здесь откроется запись по расписанию.',button('demo','Посмотреть пример','soft'))
  }
  for(const l of visible){
    const own=mine(l.id)
    html+='<article class="lesson"><div class="lesson-head"><span class="lesson-icon">'+icon('book')+'</span><div><p class="sub">'+date(l.starts)+' · '+clock(l.starts)+'–'+clock(l.ends)+'</p><h3>'+esc(l.title)+'</h3></div></div><div class="lessonfoot"><span class="status '+(isOpen(l)?'open':'')+'">'+esc(status(l))+'</span>'+button('detail',own?(own.no_show?'Не явился':own.done?'Результат защиты':'Моё место'):'Открыть очередь','outlined','data-id="'+esc(l.id)+'"')+'</div></article>'
  }paint($('#list'),html)
}
function show(type,tag,html){
  dialogMode=type;$('#modalTag').textContent=tag;paint($('#content'),html)
  if(!$('#dialog').open)$('#dialog').showModal()
}
function close(){dialogMode='';$('#dialog').close()}
$('#dialog').addEventListener('close',()=>{dialogMode=''})
$('#dialog').addEventListener('click',e=>{if(e.target===$('#dialog'))close()})
function help(){show('help','Очередь', '<h2>Как записаться</h2><ol><li>Зарегистрируйся и укажи имя, по которому тебя узнает группа.</li><li>Открой нужную пару. Когда начнётся запись, нажми «Занять место».</li><li>После защиты нажми «Защитил» — очередь продвинется к следующему студенту.</li></ol>'+button('close','Понятно','soft'))}
function field(label,name,type='text',extra=''){return '<label>'+label+'<input name="'+name+'" type="'+type+'" required '+extra+'></label>'}
const errorbox='<div class="formerror" role="alert"></div>'
function account(register=false){
  if(!ready){toast('Подождите, загружается профиль.');return}
  if(state.signedIn){show('account','Профиль','<h2>'+(state.user?'Мой профиль':'Регистрация')+'</h2><p>'+(state.admin?'Администратор группы':'Студент')+'</p><form data-form="profile">'+field('Имя и фамилия','name','text','minlength="2" maxlength="64" autocomplete="name" value="'+esc(state.user)+'"')+errorbox+'<button class="primary">Сохранить имя</button></form>' +button('notifications','Уведомления','soft cta')+(state.mode==='sites'?'<a class="link" href="/signout-with-chatgpt?return_to=/" target="_top">Выйти</a>':button('logout','Выйти','link')));return}
  if(state.mode==='sites'){show('account','Профиль','<h2>Вход в очередь</h2><p>Войди через ChatGPT, затем укажи имя для списка группы.</p><a class="primary" target="_top" href="/signin-with-chatgpt?return_to=/">Войти через ChatGPT</a>');return}
  show('account','Аккаунт студента','<h2>'+(register?'Регистрация':'Вход')+'</h2><form data-form="'+(register?'register':'login')+'">'+(register?field('Имя и фамилия','name','text','minlength="2" maxlength="64" autocomplete="name"'):'')+field('Логин','login','text','pattern="[a-zA-Z0-9_.\\-]{3,40}" autocomplete="username" title="3–40 латинских букв, цифр или знаков . _ -"')+field('Пароль · от 10 символов','password','password','minlength="10" maxlength="128" autocomplete="'+(register?'new-password':'current-password')+'"')+errorbox+'<button class="primary">'+(register?'Зарегистрироваться':'Войти')+'</button></form>'+button(register?'account':'register',register?'У меня есть аккаунт':'Создать аккаунт','link'))
}
function ensureUser(){if(!model().user){account();return false}return true}
function newLesson(lesson=null){if(!ensureUser())return
  const dt=t=>new Date(t+offset).toISOString().slice(0,16)
  const start=Math.ceil((now()+3600000)/1800000)*1800000
  show('new','Администрирование','<h2>'+(lesson?'Изменить пару':'Добавить пару')+'</h2><p>Дата и время по Казахстану (UTC+5).</p><form data-form="'+(lesson?'edit-lesson':'lesson')+'">'+field('Название пары','title','text','value="'+esc(lesson?.title||'')+'" placeholder="Например, NoSQL" minlength="2" maxlength="100"')+field('Когда откроется запись','opens','datetime-local','value="'+dt(lesson?.opens??now())+'"')+field('Начало пары','starts','datetime-local','value="'+dt(lesson?.starts??start)+'"')+field('Окончание пары','ends','datetime-local','value="'+dt(lesson?.ends??(start+3600000))+'"')+errorbox+'<button class="primary">'+(lesson?'Сохранить изменения':'Добавить в расписание')+'</button></form>')}
function detail(){
  const l=model().lessons.find(x=>x.id===selected);if(!l)return
  const waiting=rows(l.id).filter(x=>!x.done&&!x.no_show),done=rows(l.id).filter(x=>x.done),own=mine(l.id)
  const myRank=waiting.findIndex(x=>x.mine)+1
  const canOffer=x=>!demo && myRank && !x.mine && !x.done && !x.no_show && now()<l.ends
  const line=(x,i)=>'<div class="row"><span class="rank">'+(x.done?'✓':i+1)+'</span><strong>'+esc(x.name)+(x.mine?' · вы':'')+'</strong>'+(canOffer(x)?button('offer','Предложить обмен','link','data-ticket="'+x.ticket+'" data-mine="'+myRank+'" data-theirs="'+(i+1)+'"'):'')+'</div>'
  let body='<h2>'+esc(l.title)+'</h2><p>'+when(l.starts)+'–'+clock(l.ends)+'</p><div class="note">'+esc(status(l))+'</div>'
  if(own?.no_show)body+='<p>Статус: не явился</p>'
  else if(own)body+='<p><b>'+(own.done?'Защита отмечена':'Ваше место — № '+(waiting.findIndex(x=>x.mine)+1))+'</b></p>'+(own.done?'':button('done','Защитил','primary')+(demo?'':button('leave','Выйти из очереди','link')))
  else if(isOpen(l))body+=button('join','Занять место','primary cta')
  if(model().user){
    body+='<h3 class="detailtitle">В очереди · '+waiting.length+'</h3>'+(waiting.map(line).join('')||'<p>Пока никто не записался.</p>')+'<h3 class="detailtitle">Защитили · '+done.length+'</h3>'+(done.map(line).join('')||'<p>Отметок пока нет.</p>')
  }else body+='<p>Войди и зарегистрируй профиль, чтобы увидеть список студентов.</p>'
  if(!demo)body+=noticeRows(l.id)
  if(model().admin)body+=button('edit','Изменить пару','outlined cta')+button('roster','Статусы всей группы','soft')+button('delete','Удалить пару','link')
  if(busy && dialogMode==='detail')return
  show('detail',demo?'Пример · очередь':'Очередь на защиту',body)
}
async function roster(){
  const data=await request('roster',{lesson:selected})
  const body=data.people.map(x=>'<div class="row"><strong>'+esc(x.name)+'<br><small>'+(x.ticket==null?'Не записан':x.no_show?'Не явился':x.done?'Защитил':'В очереди')+'</small></strong>'+(x.no_show?button('restore','Восстановить','link','data-id="'+esc(x.id)+'"'):button('mark',x.done?'Вернуть в очередь':'Защитил','link','data-id="'+esc(x.id)+'" data-value="'+(x.done?0:1)+'"'))+(x.ticket!=null && !x.done && !x.no_show?button('absent-confirm','Не явился','link','data-id="'+esc(x.id)+'"'):'')+'</div>').join('')
  show('roster','Администрирование','<h2>Статусы группы</h2><p>'+esc(model().lessons.find(l=>l.id===selected)?.title)+'</p>'+body+button('back','К очереди','soft cta'))
}
function sample(){
  const t=now(),id='sample'
  demo={user:'Студент',admin:false,lessons:[{id,title:'Базы данных NoSQL',starts:t+900000,ends:t+5400000,opens:t-60000},{id:'later',title:'Веб-разработка',starts:t+86400000,ends:t+91800000,opens:t+7200000}],entries:[{ticket:1,lesson:id,name:'Айдана С.',done:0,mine:0},{ticket:2,lesson:id,name:'Али М.',done:0,mine:0}]}
  mode='all';day='';period='upcoming';month=key(t).slice(0,7);render()
}
async function mutate(act,b){
  if(act==='join' && !ensureUser())return
  const data={lesson:selected}
  if(act==='mark'){data.student=b.dataset.id;data.done=Number(b.dataset.value)}
  if(demo){if(act==='join'&&!mine(selected))demo.entries.push({ticket:3,lesson:selected,name:'Студент',mine:1,done:0});if(act==='done')mine(selected).done=1}
  else await request(act,data)
  await refresh();busy=false
  if(act==='mark')await roster();else detail()
  render();toast(act==='join'?'Место занято':act==='done'?'Защита отмечена':'Статус обновлён')
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b||busy)return
  if(b.dataset.period){period=b.dataset.period;day='';render();return}
  if(b.dataset.day){day=day===b.dataset.day?'':b.dataset.day;if(day){const onDay=model().lessons.filter(l=>key(l.starts)===day);period=(onDay.length?onDay.every(l=>l.ends<=now()):day<key(now()))?'past':'upcoming'}render();return}
  const act=b.dataset.act
  if(!act)return
  if(['all','mine'].includes(act)){mode=act;day='';period='upcoming';render();return}
  if(act==='prev'||act==='next'){shiftMonth(act==='prev'?-1:1);return}
  if(act==='clear'){day='';render();return}
  if(act==='demo'){sample();return}
  if(act==='exitdemo'){demo=null;render();return}
  if(act==='retry'){await refresh();return}
  if(act==='help'){help();return}
  if(act==='close'){close();return}
  if(act==='account'||act==='register'){account(act==='register');return}
  if(act==='notifications'){await openNotifications({show,request});return}
  if(act==='edit'){newLesson(model().lessons.find(l=>l.id===selected));return}
  if(act==='new'){newLesson();return}
  if(act==='detail'||act==='back'){if(b.dataset.id)selected=b.dataset.id;detail();return}
  busy=true;b.disabled=true
  try{if(act==='delete' && confirm('Удалить пару вместе с её очередью и напоминаниями?')){
      await request('delete-lesson',{lesson:selected});close();await refresh();toast('Пара удалена')
    }
    if(act==='history'){
      const {history}=await request('history',{before:Number(b.dataset.before)})
      const labels={offered:'Предложение',accepted:'Принято',declined:'Отклонено',exchanged:'Места обменены',expired:'Срок истёк',cancelled:'Отменено',no_show:'Не явился',restored:'Восстановлен'}
      show('history','Администрирование','<h2>Журнал действий</h2>'+history.map(h=>'<p>'+esc(when(h.at))+' · '+esc(h.lesson)+'<br><b>'+esc(labels[h.kind])+'</b> · '+esc(h.sender||h.actor||'Система')+' → '+esc(h.recipient||h.other)+'</p>').join('')+(history.length===50?button('history','Более ранние события','soft','data-before="'+history.at(-1).id+'"'):'')+(history.length?'':'<p>Записей пока нет.</p>'))
    }
    if(act==='absent-confirm')show('confirm','Администрирование','<h2>Неявка</h2><p>Вы действительно хотите отметить этого студента как не явившегося на защиту?</p>'+button('absent','Подтвердить','primary','data-id="'+esc(b.dataset.id)+'"')+button('roster','Отмена','link'))
    if(['offer','accept','decline','absent','restore','leave','read-notice'].includes(act)){
      if(act==='leave' && !confirm('Выйти из очереди? При повторной записи место будет в конце.'))return
      const data={lesson:b.dataset.lesson||selected,student:b.dataset.id,offer:b.dataset.offer,
        ticket:Number(b.dataset.ticket),mine:Number(b.dataset.mine),theirs:Number(b.dataset.theirs),id:Number(b.dataset.id)}
      await request(act,data)
      await refresh();busy=false
      if(['absent','restore'].includes(act))await roster()
      else if(dialogMode==='detail')detail()
      if(act==='offer')toast('Предложение отправлено на 5 минут')
    }
    if(['join','done','mark'].includes(act))await mutate(act,b)
    if(act==='roster')await roster()
    if(act==='logout'){await request('logout',{});await forgetBrowserSubscription().catch(()=>{});close();await refresh()}
  }catch(err){toast(err.message);const el=$('#content');if($('#dialog').open){let error=el.querySelector('.formerror');if(!error){error=document.createElement('p');error.className='formerror';el.append(error)}error.textContent=err.message}}
  finally{busy=false;b.disabled=false}
})
document.addEventListener('submit',async e=>{
  const f=e.target.closest('form[data-form]');if(!f)return;e.preventDefault();if(busy)return
  const data=Object.fromEntries(new FormData(f)),act=f.dataset.form
  if(act==='edit-lesson')data.lesson=selected
  if(['edit-lesson','lesson'].includes(act))for(const k of ['opens','starts','ends'])data[k]=Date.parse(data[k]+':00+05:00')
  const submit=f.querySelector('button');busy=true;submit.disabled=true
  try{await request(act,data);close();if(act==='lesson'){mode='all';day='';period=data.ends>now()?'upcoming':'past';month=key(data.starts).slice(0,7)}
    await refresh();toast(act==='edit-lesson'?'Пара обновлена':act==='lesson'?'Пара добавлена':act==='login'?'Вы вошли':'Профиль сохранён')
  }catch(err){f.querySelector('.formerror').textContent=err.message}
  finally{busy=false;submit.disabled=false}
})
render();refresh()
setInterval(()=>{if(!document.hidden&&!busy)refresh()},5000)
setInterval(()=>{if(ready && !busy){render();if(dialogMode==='detail')detail()}},1000)
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()})
