"""Small actual browser offline/PWA smoke. Does not send email or use any external service."""
import functools,http.server,threading,pathlib,os,tempfile,zipfile,json
from playwright.sync_api import sync_playwright,expect
root=pathlib.Path(__file__).resolve().parents[1]
class Quiet(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(root/'dist')))
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f'http://127.0.0.1:{server.server_port}'
try:
 with sync_playwright() as p:
  browser=p.chromium.launch(executable_path=os.environ.get('CHROME_BIN','/tmp/chromium'),headless=True,args=['--disable-dev-shm-usage'])
  ctx=browser.new_context(viewport={'width':1440,'height':900},service_workers='allow',accept_downloads=True)
  page=ctx.new_page();errors=[];external=[]
  page.on('pageerror',lambda e:errors.append(str(e)))
  page.on('request',lambda r: external.append(r.url) if not r.url.startswith((origin,'blob:','data:','about:')) else None)
  page.goto(origin,wait_until='load',timeout=60000)
  expect(page.get_by_role('heading',name='Tạo hồ sơ hàng loạt')).to_be_visible()
  page.wait_for_function("navigator.serviceWorker.controller !== null",timeout=120000)
  cache=page.evaluate("async()=>{const names=await caches.keys();const a=await caches.open(names.find(n=>n.startsWith('hepi-batch-static-')));return (await a.keys()).length}")
  assert cache>=10,cache
  ctx.set_offline(True);page.reload(wait_until='domcontentloaded',timeout=60000)
  expect(page.get_by_role('button',name='Dùng hồ sơ mẫu')).to_be_visible(timeout=30000)
  page.screenshot(path='/tmp/hepi-app-home.png',full_page=False)
  page.get_by_role('button',name='Dùng hồ sơ mẫu').click()
  expect(page.locator('.hepi-pdf-host.is-edit .selectable[data-hepi-number]')).to_have_count(3,timeout=60000)
  page.screenshot(path='/tmp/hepi-app-pdf-editor.png',full_page=False)
  page.get_by_role('button',name='Quay lại').click()
  checks=page.locator('table tbody input[type=checkbox]')
  expect(checks).to_have_count(3)
  checks.nth(1).uncheck();checks.nth(2).uncheck()
  page.get_by_role('button',name='Tiếp theo').click()
  expect(page.locator('.hepi-pdf-host.is-edit .selectable[data-hepi-number]')).to_have_count(3,timeout=60000)
  page.get_by_role('button',name='Tiếp theo').click()
  expect(page.get_by_role('heading',name='Mẫu đã liên kết')).to_be_visible()
  page.get_by_role('button',name='Tiếp theo').click()
  page.get_by_role('button',name='Kiểm tra 1 hồ sơ').click()
  expect(page.get_by_text('Đạt kiểm tra',exact=True)).to_be_visible(timeout=60000)
  page.get_by_role('button',name='Tiếp theo').click()
  page.get_by_role('button',name='Bắt đầu tạo').click()
  expect(page.get_by_role('button',name='Tải ZIP (1)')).to_be_enabled(timeout=60000)
  with tempfile.TemporaryDirectory() as tmp:
   with page.expect_download() as d:page.get_by_role('button',name='Tải ZIP (1)').click()
   path=pathlib.Path(tmp)/'batch.zip';d.value.save_as(path)
   with zipfile.ZipFile(path) as z:
    pdfs=[n for n in z.namelist() if n.endswith('.pdf')];assert len(pdfs)==1
    assert z.read(pdfs[0]).startswith(b'%PDF-')
    manifest=json.loads(z.read('report.json'));assert manifest['succeeded']==1 and manifest['total']==1
  assert not errors,errors
  assert not external,external
  print(json.dumps({'offlineReload':True,'cachedAssets':cache,'generatedPdf':1,'externalRequests':external,'pageErrors':errors},ensure_ascii=False))
  ctx.close();browser.close()
finally:server.shutdown();server.server_close()
