"""Optional Linux Chromium integration test. Injects a PushEvent through CDP. See docs/web-push.md."""
import json, os, tempfile, subprocess, time, shutil, socket
from pathlib import Path
from playwright.sync_api import sync_playwright
base=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as d:
 work=Path(d)/'app'
 shutil.copytree(base,work,ignore=shutil.ignore_patterns('node_modules','.git','data'))
 sock=socket.socket();sock.bind(('127.0.0.1',0));port=sock.getsockname()[1];sock.close()
 url='http://localhost:'+str(port)
 server=subprocess.Popen(['node','server/local.mjs'],cwd=work,env={**os.environ,'PORT':str(port)},stdout=subprocess.PIPE)
 try:
  server.stdout.readline()
  with sync_playwright() as p:
   ctx=p.chromium.launch_persistent_context(str(Path(d)/'browser'),executable_path=os.environ.get('CHROMIUM_BINARY'),headless=True,args=['--disable-dev-shm-usage'])
   ctx.grant_permissions(['notifications'],origin=url)
   keeper=ctx.new_page();cdp=ctx.new_cdp_session(keeper);registrations={}
   def register(data):
    for r in data.get('registrations',[]):registrations[r['scopeURL']]=r['registrationId']
   cdp.on('ServiceWorker.workerRegistrationUpdated',register)
   cdp.send('ServiceWorker.enable')
   page=ctx.new_page();page.goto(url);page.evaluate('navigator.serviceWorker.ready.then(r=>!!r.active)')
   page.get_by_role('button',name='Войти').click();page.get_by_role('button',name='Создать аккаунт').click()
   page.locator('[name=name]').fill('Тестовый студент');page.locator('[name=login]').fill('device-test');page.locator('[name=password]').fill('demo-password-123')
   page.get_by_role('button',name='Зарегистрироваться').click();page.get_by_role('button',name='Тестовый студент').click()
   page.get_by_role('button',name='Уведомления',exact=True).click();page.get_by_text('Выключены на этом устройстве',exact=True).wait_for()
   print('PASS profile and permission settings, service worker registered',flush=True)
   channel='integration-device'
   page.evaluate("""async(channel)=>{const r=await navigator.serviceWorker.ready;const m=new MessageChannel();await new Promise(ok=>{m.port1.onmessage=ok;r.active.postMessage({type:'push-channel',channel},[m.port2])})}""",channel)
   row=next(v for k,v in registrations.items() if k==url+'/')
   page.close()
   for t in ctx.pages:
    assert not t.url.startswith(url)
   payload={'id':'123','lesson':'math','channel':channel,'tag':'test','title':'Порядок · тест','body':'Проверка фона'}
   def inject(msg):cdp.send('ServiceWorker.deliverPushMessage',{'origin':url,'registrationId':row,'data':json.dumps(msg,ensure_ascii=False)})
   inject(payload)
   page=ctx.new_page();page.goto(url)
   page.wait_for_function("navigator.serviceWorker.ready.then(async r=>(await r.getNotifications()).some(n=>n.title==='Порядок · тест'))",timeout=12000)
   print('PASS closed site tab: Chromium delivered push event to worker and showed a persistent notification',flush=True)
   page.evaluate("navigator.serviceWorker.ready.then(async r=>(await r.getNotifications()).forEach(n=>n.close()))")
   inject(payload)
   page.wait_for_timeout(800)
   assert page.evaluate('navigator.serviceWorker.ready.then(async r=>(await r.getNotifications()).length)')==0
   print('PASS repeat event did not redisplay dismissed notification',flush=True)
   ctx.close()
 finally:server.terminate();server.wait()
