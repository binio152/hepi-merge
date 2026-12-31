"""Real browser smoke of the built app, no external service and synthetic data only.

Run after npm run build:
  python -m playwright install chromium --only-shell
  python tests/pdf-ui.smoke.py
Set PLAYWRIGHT_BROWSERS_PATH or CHROME_BIN if local installed browsers live elsewhere.
This deliberately aborts and reports any browser request outside its local test origin.
"""
from __future__ import annotations
import functools, http.server, json, os, pathlib, tempfile, threading, zipfile
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

root = pathlib.Path(__file__).resolve().parents[1]
dist = pathlib.Path(os.environ.get('HEPI_DIST', str(root / 'dist')))
assert (dist / "index.html").is_file(), "Run npm run build first."

class Silent(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args): pass

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Silent, directory=str(dist)))
threading.Thread(target=server.serve_forever, daemon=True).start()
port = server.server_port
origin = f"http://127.0.0.1:{port}"
external_requests: list[str] = []
failed_local: list[dict] = []
errors: list[str] = []
console_errors: list[str] = []

def new_context(browser, viewport, mobile=False):
    ctx = browser.new_context(
        viewport=viewport, device_scale_factor=1, is_mobile=mobile,
        has_touch=mobile, service_workers="block", accept_downloads=True)
    def route_request(route):
        u = urlparse(route.request.url)
        if u.scheme in ("blob", "data", "about") or (u.scheme=="http" and u.hostname=="127.0.0.1" and u.port==port):
            route.continue_()
        else:
            external_requests.append(route.request.url)
            route.abort()
    ctx.route("**/*", route_request)
    ctx.on("requestfailed", lambda r: failed_local.append({"url":r.url,"error":r.failure})
        if r.url.startswith(origin) else None)
    return ctx

def track(page):
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda m: console_errors.append(m.text) if m.type=="error" else None)

def sample(page):
    page.goto(origin, wait_until="domcontentloaded")
    expect(page.get_by_role("button",name="Dùng hồ sơ mẫu")).to_be_visible(timeout=30000)
    page.get_by_role("button",name="Dùng hồ sơ mẫu").click()
    expect(page.locator(".hepi-pdf-viewport")).to_be_visible(timeout=20000)
    expect(page.locator(".hepi-pdf-overlay")).to_have_count(0,timeout=60000)
    expect(page.locator(".hepi-pdf-field-btn")).to_have_count(3,timeout=60000)
    expect(page.locator(".hepi-pdf-host.is-edit .selectable[data-hepi-number]")).to_have_count(3,timeout=60000)
    field_bbox=page.locator(".hepi-pdf-host.is-edit .selectable[data-hepi-number='01']").bounding_box()
    assert field_bbox and field_bbox["width"]>12 and field_bbox["height"]>2, {"tiny_field":field_bbox}

def next_step(page):
    page.get_by_role("button",name="Tiếp theo").click()

def validate_width(page):
    size=page.evaluate("({width:innerWidth,scroll:document.documentElement.scrollWidth,panel:document.querySelector('.hepi-pdf-viewport').getBoundingClientRect().width})")
    assert size["scroll"] <= size["width"]+1, f"Horizontal page overflow: {size}"
    assert size["panel"] <= size["width"]+1, f"Editor viewport overflow: {size}"
    return size

def run():
    with sync_playwright() as p:
        kwargs={"headless":True,"args":["--disable-dev-shm-usage"]}
        if os.environ.get("CHROME_BIN"): kwargs["executable_path"]=os.environ["CHROME_BIN"]
        browser=p.chromium.launch(**kwargs)
        try:
            with tempfile.TemporaryDirectory(prefix="hepi-batch-smoke-") as tmp:
                ctx=new_context(browser,{"width":1440,"height":960})
                page=ctx.new_page();track(page)
                sample(page)
                desktop=validate_width(page); print('desktop template',desktop,flush=True)
                page.screenshot(path=str(pathlib.Path(tmp)/"desktop-template.png"),full_page=False)
                next_step(page)
                expect(page.locator(".hepi-pdf-host.is-preview")).to_be_visible(timeout=30000)
                expect(page.locator(".hepi-pdf-overlay")).to_have_count(0,timeout=60000)
                expect(page.locator(".hepi-pdf-host.is-preview [data-hepi-number]")).to_have_count(0)
                expect(page.locator(".hepi-pdf-issues")).to_have_count(0,timeout=30000)
                next_step(page)
                page.get_by_role("button",name="Kiểm tra 3 hồ sơ").click()
                expect(page.get_by_text("Đạt kiểm tra",exact=True)).to_be_visible(timeout=30000)
                page.get_by_role("button",name="Tạo bản PDF xem thử").click()
                expect(page.locator("iframe[title='Bản PDF xem thử']")).to_be_visible(timeout=30000)
                next_step(page)
                page.get_by_role("button",name="Bắt đầu tạo").click()
                expect(page.get_by_role("button",name="Tải ZIP (3)")).to_be_enabled(timeout=60000)
                with page.expect_download(timeout=30000) as event:
                    page.get_by_role("button",name="Tải ZIP (3)").click()
                zip_path=pathlib.Path(tmp)/"result.zip"; event.value.save_as(str(zip_path))
                with zipfile.ZipFile(zip_path) as archive:
                    files=archive.namelist()
                    assert len([name for name in files if name.endswith(".pdf")])==3,files
                    assert all(archive.read(name).startswith(b"%PDF-") for name in files if name.endswith(".pdf")),files
                print('desktop review/zip passed',flush=True); ctx.close()

                mobile_ctx=new_context(browser,{"width":390,"height":844},mobile=True)
                mobile_page=mobile_ctx.new_page();track(mobile_page)
                sample(mobile_page);mobile=validate_width(mobile_page)
                mobile_page.get_by_role("button",name="+ Văn bản").click()
                expect(mobile_page.locator(".hepi-pdf-field-btn")).to_have_count(4,timeout=30000)
                expect(mobile_page.locator(".hepi-pdf-host.is-edit .selectable[data-hepi-number='04']")).to_have_count(1,timeout=30000)
                mobile_page.locator(".hepi-pdf-field-btn").nth(3).click()
                expect(mobile_page.locator(".hepi-pdf-field-btn").nth(3)).to_have_attribute("aria-pressed","true")
                mobile_field=mobile_page.locator(".hepi-pdf-host.is-edit .selectable[data-hepi-number='04']")
                original_position=mobile_field.evaluate("e=>[e.style.left,e.style.top]")
                arrow=mobile_page.get_by_role("button",name="Dịch phải")
                expect(arrow).to_be_enabled()
                arrow.tap()
                expect(arrow).to_be_enabled(timeout=10000)
                mobile_page.wait_for_function("old=>document.querySelector('.hepi-pdf-host.is-edit .selectable[data-hepi-number=\"04\"]').style.left!==old",arg=original_position[0])
                nudged_position=mobile_field.evaluate("e=>[e.style.left,e.style.top]")
                assert original_position!=nudged_position
                arrow.tap()
                mobile_page.wait_for_function("old=>document.querySelector('.hepi-pdf-host.is-edit .selectable[data-hepi-number=\"04\"]').style.left!==old",arg=nudged_position[0])
                nudged_position=mobile_field.evaluate("e=>[e.style.left,e.style.top]")
                if os.environ.get("HEPI_NUDGE_SCREENSHOT"):
                    mobile_page.screenshot(path=os.environ["HEPI_NUDGE_SCREENSHOT"],full_page=True)
                mobile_page.get_by_role("button",name="Quay lại").tap()
                mobile_page.get_by_role("button",name="Tiếp theo").tap()
                expect(mobile_field).to_have_count(1,timeout=30000)
                assert mobile_field.evaluate("e=>[e.style.left,e.style.top]")==nudged_position
                # Optional exploratory touch test; bundled PDFME touch dragging is not yet verified.
                if os.environ.get('HEPI_TOUCH_DRAG')=='1':
                    mobile_field=mobile_page.locator(".hepi-pdf-host.is-edit .selectable[data-hepi-number='04']")
                    mobile_field.scroll_into_view_if_needed()
                    mobile_box=mobile_field.bounding_box()
                    mobile_before=mobile_field.evaluate("e=>[e.style.left,e.style.top]")
                    assert mobile_box and mobile_box["width"]>2
                    tx=mobile_box["x"]+mobile_box["width"]/2;ty=mobile_box["y"]+mobile_box["height"]/2
                    cdp=mobile_ctx.new_cdp_session(mobile_page)
                    cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':tx,'y':ty}]})
                    for offset in range(2,24,2):
                        cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':tx+offset,'y':ty+offset/3}]})
                        mobile_page.wait_for_timeout(16)
                    cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
                    mobile_page.wait_for_timeout(200)
                    mobile_after=mobile_field.evaluate("e=>[e.style.left,e.style.top]")
                    assert mobile_after!=mobile_before, {'touch_drag_before':mobile_before,'touch_drag_after':mobile_after}
                print('mobile template/quick add/nudge tap and persistence passed',mobile,flush=True); mobile_ctx.close()

                drag_ctx=new_context(browser,{"width":1440,"height":960})
                drag_page=drag_ctx.new_page();track(drag_page);sample(drag_page)
                drag_page.get_by_role("button",name="+ Văn bản").click()
                new_field=drag_page.locator(".hepi-pdf-host.is-edit .selectable[data-hepi-number='04']")
                expect(new_field).to_have_count(1,timeout=30000)
                new_field.scroll_into_view_if_needed()
                new_field.click()
                before=new_field.bounding_box()
                old_style=new_field.evaluate("e=>[e.style.left,e.style.top]")
                assert before and before["width"]>2 and before["height"]>2,before
                x,y=before["x"]+before["width"]/2,before["y"]+before["height"]/2
                drag_page.mouse.move(x,y)
                drag_page.mouse.down()
                drag_page.mouse.move(x+45,y+20,steps=12)
                drag_page.mouse.up()
                drag_page.wait_for_timeout(160)
                after=new_field.bounding_box()
                new_style=new_field.evaluate("e=>[e.style.left,e.style.top]")
                assert old_style!=new_style, {"old_style":old_style,"new_style":new_style}
                assert after and (abs(after["x"]-before["x"])>5 or abs(after["y"]-before["y"])>5), {"before":before,"after":after}
                drag_page.get_by_role("button",name="Quay lại").click()
                next_step(drag_page)
                expect(new_field).to_have_count(1,timeout=30000)
                assert new_field.evaluate("e=>[e.style.left,e.style.top]")==new_style, "Dragged field did not persist when reopening PDF editor"
                drag_ctx.close()

                assert not external_requests, {"external_requests":external_requests}
                assert not failed_local, {"failed_local":failed_local}
                assert not errors, {"page_errors":errors}
                print(json.dumps({"desktop":desktop,"mobile":mobile,"created_pdfs":3,
                    "drag_moved":True,"external_requests":external_requests,"local_failures":failed_local,
                    "page_errors":errors,"console_errors":console_errors},ensure_ascii=False,indent=2))
        finally:
            browser.close()


if __name__=="__main__":
    try: run()
    finally: server.shutdown()
