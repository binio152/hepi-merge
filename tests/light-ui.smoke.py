"""Production UI smoke of lightweight PDF export, reload and verified ZIP download."""
from __future__ import annotations
import functools, http.server, json, os, pathlib, tempfile, threading, zipfile
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect
root = pathlib.Path(__file__).resolve().parents[1]
dist = pathlib.Path(os.environ.get('HEPI_DIST', str(root / 'dist')))
assert (dist / 'index.html').is_file(), 'Build the production app first.'
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*_): pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(dist)))
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f'http://127.0.0.1:{server.server_port}'
external=[];failures=[];errors=[]
try:
    with sync_playwright() as p:
        kwargs={'headless':True,'args':['--disable-dev-shm-usage']}
        if os.environ.get('CHROME_BIN'):kwargs['executable_path']=os.environ['CHROME_BIN']
        b=p.chromium.launch(**kwargs)
        try:
            ctx=b.new_context(viewport={'width':1440,'height':960},service_workers='block',accept_downloads=True)
            def route(r):
                u=r.request.url
                if u.startswith(origin+'/') or urlparse(u).scheme in ('blob','data','about'):r.continue_()
                else:external.append(u);r.abort()
            ctx.route('**/*',route)
            ctx.on('requestfailed',lambda request:failures.append(request.url) if request.url.startswith(origin) else None)
            page=ctx.new_page();page.on('pageerror',lambda error:errors.append(str(error)))
            page.goto(origin)
            page.get_by_role('button',name='Dùng hồ sơ mẫu').click()
            expect(page.locator('.hepi-pdf-field-btn')).to_have_count(3,timeout=60000)
            page.get_by_role('button',name='Tiếp theo').click()
            expect(page.locator('.hepi-pdf-overlay')).to_have_count(0,timeout=60000)
            page.get_by_role('button',name='Tiếp theo').click()
            page.get_by_label('Chế độ nhẹ / cứu hộ').check()
            page.get_by_label('Số hồ sơ mỗi phần').select_option('2')
            page.get_by_role('button',name='Kiểm tra 3 hồ sơ').click()
            expect(page.get_by_text('Đạt kiểm tra',exact=True)).to_be_visible(timeout=30000)
            page.get_by_role('button',name='Tiếp theo').click()
            page.get_by_role('button',name='Tạo đợt nhẹ').click()
            expect(page.get_by_text('Kết quả từng phần')).to_be_visible(timeout=30000)
            expect(page.get_by_text('Hoàn thành · 3/3 hồ sơ')).to_be_visible(timeout=60000)
            expect(page.get_by_text('Phần 1 · 2 hồ sơ')).to_be_visible()
            expect(page.get_by_text('Phần 2 · 1 hồ sơ')).to_be_visible()
            page.reload();page.get_by_role('button',name='Đợt lưu',exact=True).click()
            expect(page.get_by_text('Hoàn thành · 3/3 hồ sơ')).to_be_visible(timeout=30000)
            expect(page.get_by_role('button',name='ZIP',exact=True)).to_have_count(2)
            shots=os.environ.get('HEPI_LIGHT_SCREENSHOTS')
            if shots:
                directory=pathlib.Path(shots);directory.mkdir(parents=True,exist_ok=True)
                page.screenshot(path=directory/'light-desktop.png',full_page=True)
                page.set_viewport_size({'width':390,'height':844})
                page.screenshot(path=directory/'light-mobile.png',full_page=True)
                dimensions=page.evaluate("({width:innerWidth,scroll:document.documentElement.scrollWidth})")
                assert dimensions['scroll']<=dimensions['width']+1,dimensions
                page.set_viewport_size({'width':1440,'height':960})
            results=[]
            with tempfile.TemporaryDirectory() as tmp:
                for i,n in enumerate([2,1]):
                    with page.expect_download(timeout=30000) as e:page.get_by_role('button',name='ZIP',exact=True).nth(i).click()
                    path=pathlib.Path(tmp)/f'part{i}.zip';e.value.save_as(path)
                    with zipfile.ZipFile(path) as z:
                        manifest=json.loads(z.read('report.json'))
                        entries=manifest['entries']; assert len(entries)==n,manifest
                        files=[s for s in z.namelist() if s.endswith('.pdf')]
                        assert len(files)==n and all(z.read(f).startswith(b'%PDF-') for f in files),files
                        assert all(e['status']=='success' for e in entries),manifest
                        results.extend((e['id'],e['folder']) for e in entries)
            assert len(set(i[0] for i in results))==3 and len(set(i[1] for i in results))==3,results
            page.once('dialog',lambda d:d.dismiss());page.get_by_role('button',name='Xóa đợt lưu').click()
            expect(page.get_by_text('Hoàn thành · 3/3 hồ sơ')).to_be_visible()
            page.once('dialog',lambda d:d.accept());page.get_by_role('button',name='Xóa đợt lưu').click()
            expect(page.get_by_text('Chưa có đợt lưu',exact=True)).to_be_visible(timeout=30000)
            page.reload();page.get_by_role('button',name='Đợt lưu',exact=True).click()
            expect(page.get_by_text('Chưa có đợt lưu',exact=True)).to_be_visible(timeout=30000)
            assert not external and not failures and not errors,(external,failures,errors)
            print(json.dumps({'parts':[2,1],'records':results,'reload':True,'delete_confirm':True,'external':external,'failures':failures,'errors':errors},ensure_ascii=False,indent=2))
            ctx.close()
        finally:b.close()
finally:server.shutdown()
