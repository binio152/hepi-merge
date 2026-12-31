"""Run with the local QA Chromium, never any external endpoints.

  ./node_modules/.bin/vite build --config tests/light-idb.vite.config.ts --outDir /tmp/hepi-light-test --emptyOutDir
  CHROME_BIN=/tmp/chromium HEPI_LIGHT_DIST=/tmp/hepi-light-test python tests/light-idb-browser.smoke.py
"""
import functools,http.server,json,os,pathlib,threading
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
dist=pathlib.Path(os.environ.get('HEPI_LIGHT_DIST','/tmp/hepi-light-test'))
assert (dist/'tests/light-idb-browser.html').is_file()
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(dist)))
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f'http://127.0.0.1:{server.server_port}'
external=[];failures=[];errors=[]
try:
    with sync_playwright() as p:
        kwargs={'headless':True,'args':['--disable-dev-shm-usage']}
        if os.environ.get('CHROME_BIN'):kwargs['executable_path']=os.environ['CHROME_BIN']
        browser=p.chromium.launch(**kwargs)
        try:
            context=browser.new_context(service_workers='block')
            def route(r):
                url=r.request.url
                if url.startswith(origin+'/') or urlparse(url).scheme in ('blob','data','about'):r.continue_()
                else:external.append(url);r.abort()
            context.route('**/*',route)
            context.on('requestfailed',lambda request: failures.append(request.url) if request.url.startswith(origin) else None)
            page=context.new_page()
            page.on('pageerror',lambda error:errors.append(str(error)))
            results=[]
            for phase in ['first','resume']:
                page.goto(origin+'/tests/light-idb-browser.html?phase='+phase)
                expect(page.locator('#result[data-status]')).to_have_count(1,timeout=60000)
                assert page.locator('#result').get_attribute('data-status')=='passed',page.locator('#result').inner_text()
                results.append(json.loads(page.locator('#result').inner_text()))
            assert not external and not failures and not errors,(external,failures,errors)
            print(json.dumps({'browser':'actual Chromium','results':results,'external':external,'failures':failures,'page_errors':errors},ensure_ascii=False,indent=2))
            context.close()
        finally:browser.close()
finally:server.shutdown()
