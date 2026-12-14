#!/usr/bin/env python3
"""pump-manual PWA(오프라인·홈 화면 설치) 검수 — 실제 화면을 띄워 확인한다.

확인 항목
 1) 첫 방문: 페이지가 뜨고 콘솔 오류가 없다 (매뉴얼 본문이 그대로 보인다)
 2) manifest·아이콘·sw.js 가 200 으로 받아지고 manifest 내용이 맞다
 3) 서비스 워커가 등록·활성화되고 매뉴얼·아이콘이 캐시에 들어간다
 4) 오프라인으로 바꾼 뒤 새로고침해도 매뉴얼이 그대로 열린다
 5) 오프라인에서도 검색이 동작한다(모델명 입력 → 결과 카드)

실행:
  LD_LIBRARY_PATH=/workspace/.browserlibs/root/usr/lib/x86_64-linux-gnu:/workspace/.libs/usr/lib/x86_64-linux-gnu \
  python3 tests/pwa_check.py .
  # 배포된 실제 주소로 검수할 때
  python3 tests/pwa_check.py https://agudwns779-sys.github.io/pump-manual/
"""
import asyncio, json, sys, os, threading, http.server, socketserver, functools, pathlib

ARG = sys.argv[1] if len(sys.argv) > 1 else '.'
LIVE = ARG.startswith('http')
ROOT = pathlib.Path('.' if LIVE else ARG).resolve()
PORT = int(os.environ.get('PWACHECK_PORT', '8767'))
BASE = ARG if LIVE else f'http://127.0.0.1:{PORT}/'
SHOT = pathlib.Path(os.environ.get('PWACHECK_SHOT', str(ROOT / 'tests' / 'pwa-offline-after.png')))


def serve():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(('127.0.0.1', PORT), handler) as httpd:
        httpd.serve_forever()

async def main():
    from playwright.async_api import async_playwright
    if not LIVE:
        threading.Thread(target=serve, daemon=True).start()
        await asyncio.sleep(0.6)
    errors = []
    out = {'ok': True, 'base': BASE, 'checks': {}}
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        ctx = await browser.new_context(viewport={'width': 1280, 'height': 900})
        page = await ctx.new_page()
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))

        resp = await page.goto(BASE, wait_until='load', timeout=60000)
        out['checks']['1_page_200'] = bool(resp and resp.status == 200)
        await page.wait_for_timeout(2500)
        out['title'] = await page.title()
        out['checks']['1_rendered'] = '매뉴얼' in out['title'] and await page.locator('.topbar').count() > 0

        # 2) manifest 주입·내용·파일 응답
        man_href = await page.evaluate("document.querySelector('link[rel=manifest]')?.href || ''")
        out['manifest_href'] = man_href
        out['checks']['2_manifest_link'] = man_href.endswith('manifest.webmanifest')
        man = await page.evaluate("""async () => {
            try { const r = await fetch('manifest.webmanifest', {cache:'no-store'});
                  if (!r.ok) return {status:r.status};
                  const j = await r.json(); return {status:r.status, name:j.name, display:j.display,
                    icons:(j.icons||[]).map(i=>i.sizes)}; } catch(e) { return {error:String(e)}; }
        }""")
        out['manifest'] = man
        out['checks']['2_manifest_ok'] = man.get('status') == 200 and man.get('name') and len(man.get('icons') or []) >= 4
        files = await page.evaluate("""async () => {
            const list = ['sw.js','pmsync.js','icon-192.png','icon-512.png','apple-touch-icon.png','manifest.webmanifest'];
            const r = {};
            for (const f of list) { try { r[f] = (await fetch(f, {method:'GET', cache:'no-store'})).status; } catch(e) { r[f] = -1; } }
            return r;
        }""")
        out['static_status'] = files
        out['checks']['2_static_200'] = all(v == 200 for v in files.values())

        # 3) 서비스 워커 등록·캐시
        sw_state = await page.evaluate("""async () => {
            const reg = await navigator.serviceWorker.getRegistration();
            if (!reg) return 'none';
            return (reg.active || reg.installing || reg.waiting)?.state || 'none';
        }""")
        out['sw_state'] = sw_state
        out['checks']['3_sw_active'] = sw_state in ('activated', 'activating')
        cached = await page.evaluate("""async () => {
            const keys = await caches.keys();
            if (!keys.length) return [];
            const c = await caches.open(keys[0]);
            return (await c.keys()).map(r => new URL(r.url).pathname);
        }""")
        out['cache_keys'] = cached
        out['checks']['3_cached_core'] = any(u == '/' or u.endswith('index.html') for u in cached) and \
            any(u.endswith('pmsync.js') for u in cached)

        # 4) 오프라인 새로고침
        await ctx.set_offline(True)
        offline_ok, err = True, ''
        try:
            await page.reload(wait_until='load', timeout=30000)
        except Exception as e:
            offline_ok, err = False, str(e)[:160]
        await page.wait_for_timeout(1200)
        out['checks']['4_offline_reload'] = offline_ok
        if err:
            out['offline_error'] = err
        head = await page.evaluate("document.body.innerText.slice(0, 80)")
        out['offline_head'] = head
        out['checks']['4_offline_body'] = ('펌프' in head) and await page.locator('.topbar').count() > 0

        # 5) 오프라인 검색
        result_text = ''
        try:
            await page.locator('#q').first.fill('NDP-25')
            await page.wait_for_timeout(1500)
            shown = await page.evaluate("!document.getElementById('results')?.hidden")
            result_text = await page.evaluate("document.getElementById('results')?.innerText || ''")
        except Exception as e:
            shown = False
            out['search_error'] = str(e)[:160]
        out['offline_search_visible'] = shown
        out['offline_search_sample'] = result_text[:120].replace('\n', ' | ')
        out['checks']['5_offline_search'] = bool(shown) and ('NDP-25' in result_text)
        await page.screenshot(path=str(SHOT), full_page=False)
        out['screenshot'] = str(SHOT)

        await ctx.set_offline(False)
        real_errors = [e for e in errors if 'favicon' not in e and 'ERR_INTERNET_DISCONNECTED' not in e]
        out['console_errors'] = errors[:10]
        out['checks']['1_no_console_error'] = len(real_errors) == 0
        await browser.close()

    out['ok'] = all(v for v in out['checks'].values() if isinstance(v, bool))
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0 if out['ok'] else 1

sys.exit(asyncio.run(main()))
