import base64, io, json, os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from PIL import Image

out=Path(__file__).resolve().parents[2].parent/'studio-chat-handoff'
api='**/api/akaun/copilot/studio-visual'
photo=io.BytesIO()
Image.new('RGB',(192,128),'#e78757').save(photo,format='PNG')
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.getenv('STUDIO_CHROMIUM'),args=['--no-sandbox','--no-proxy-server'])
    for w in (int(os.environ.get('CV_WIDTH','390')),):
        ctx=browser.new_context(viewport={'width':w,'height':990},accept_downloads=True)
        page=ctx.new_page()
        page.add_init_script("""
          window.fixtureMicrophoneRequests = 0;
          localStorage.setItem("beshare-tema", "gelap");
          Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
            value: async () => { window.fixtureMicrophoneRequests++; throw new Error('Microphone disabled in UI test'); }
          });
        """)
        page.goto('http://localhost:8000/qa')
        page.get_by_role('button',name='Buka akaun ujian').click()
        page.get_by_role('button',name='Tanya Copilot',exact=True).click()
        def el(key):return page.locator('#cv-'+key)
        message=page.locator('#tulis')
        sends=[]
        advice=[]
        def record(req):
            if req.method=='POST' and req.url.endswith('/studio-visual'):sends.append(req.post_data_json)
            if req.method=='POST' and req.url.endswith('/copilot/bijak'):advice.append(req.post_data_json)
        page.on('request',record)
        el('plus').click()
        expect(el('add')).to_be_visible()
        with page.expect_file_chooser() as chooser:el('add').click()
        chooser.value.set_files({'name':'produk-ujian.png','mimeType':'image/png','buffer':photo.getvalue()})
        expect(el('draft')).to_contain_text('produk-ujian.png')
        expect(el('thumb')).to_be_visible()
        assert sends==[]
        if w==1366:
            page.route(api,lambda route: route.fulfill(status=200,json={'available':False},headers={'Access-Control-Allow-Origin':'http://localhost:8000'}) if route.request.method=='GET' else route.continue_())
            message.fill('Tukar latar kepada merah jambu.')
            page.locator('#hantar').click()
            expect(el('status')).to_contain_text('Gambar belum dihantar.')
            assert sends==[]
            page.unroute(api)
        message.fill('Tukar latar kepada merah jambu.')
        page.locator('#hantar').click()
        cards=page.locator('.cv-card')
        expect(cards).to_have_count(1,timeout=14000)
        expect(cards.locator('img')).to_be_visible()
        assert len(sends)==1 and sends[0]['mode']=='edit' and not advice
        im=Image.open(io.BytesIO(base64.b64decode(sends[0]['photo']['data'])))
        assert im.size==(192,128)
        with page.expect_download() as dl:cards.get_by_role('link',name='Muat turun gambar').click()
        with Image.open(dl.value.path()) as result:assert result.size==(600,600)
        expect(el('draft')).to_be_hidden()
        message.fill('Ubah latar jadi champagne.')
        page.locator('#hantar').click()
        expect(el('note')).to_be_visible()
        assert len(sends)==1
        page.locator('#hantar').click()
        expect(cards).to_have_count(2,timeout=14000)
        assert len(sends)==2 and sends[1]['mode']=='edit'
        im=Image.open(io.BytesIO(base64.b64decode(sends[1]['photo']['data'])))
        assert im.size==(600,600)
        if w==1366:
            cards.last.scroll_into_view_if_needed()
            page.locator('#log').evaluate('e=>e.scrollTop=e.scrollHeight')
            page.screenshot(path=out/'BeShare-Copilot-Chat-Gambar.png')
            # Do not burn the third fixture reservation to simulate a transient error.
            page.route(api,lambda route: route.fulfill(status=502,json={'error':'Ujian kegagalan.'},headers={'Access-Control-Allow-Origin':'http://localhost:8000'}) if route.request.method=='POST' else route.continue_())
            message.fill('Ubah latar lagi.')
            page.locator('#hantar').click()
            page.locator('#hantar').click()
            expect(el('status')).to_contain_text('Gambar sebelumnya kekal.')
            expect(cards).to_have_count(2)
            page.unroute(api)
            el('remove').click()
        message.fill('Beri saya nasihat jualan minggu ini.')
        page.locator('#hantar').click()
        expect(page.locator('#log')).to_contain_text('Respons contoh: Fokus',timeout=14000)
        assert len(advice)==1
        expect(cards).to_have_count(2)
        before_navigation = len(sends)
        expect(page.locator('#cakap')).to_have_count(0)
        expect(page.locator('#suara-buka')).to_be_hidden()
        expect(page.locator('#sembang')).to_be_visible()
        page.locator('button[data-pergi="ai-live"]:visible').click()
        expect(page).to_have_url('http://localhost:8000/penasihat/#ai-live')
        expect(page.locator('#ai-live-tajuk')).to_be_focused()
        expect(page.locator('#sembang')).to_be_hidden()
        expect(page.locator('#suara-panel')).to_be_hidden()
        if os.getenv('CV_AI_LIVE_SHOT'):
            page.add_style_tag(content="#qa-suara{display:none!important}")
            page.screenshot(path=Path(os.environ['CV_AI_LIVE_SHOT']) / f'Copilot-AI-Live-{w}px.png')
        page.locator('#suara-buka').click()
        expect(page.locator('#suara-panel')).to_be_visible()
        assert page.evaluate('window.fixtureMicrophoneRequests') == 0
        page.keyboard.press('Escape')
        expect(page.locator('#suara-panel')).to_be_hidden()
        page.locator('button[data-pergi="nasihat"]:visible').click()
        expect(page.locator('#sembang')).to_be_visible()
        expect(cards).to_have_count(2)
        assert len(sends) == before_navigation
        page.reload()
        expect(page.locator('#mesej')).to_be_visible(timeout=14000)
        expect(cards).to_have_count(0)
        expect(el('plus')).to_be_visible(timeout=14000)
        message.fill('Edit gambar tadi.')
        count=len(sends)
        page.locator('#hantar').click()
        expect(el('status')).to_contain_text('tiada dalam sesi ini')
        assert len(sends)==count
        el('plus').click()
        el('create').click()
        expect(el('draft')).to_contain_text('Cipta gambar baharu')
        if w==390:
            message.fill('Poster latte minimal.')
            page.locator('#hantar').click()
            expect(cards).to_have_count(1,timeout=14000)
            assert sends[-1]['mode']=='create' and 'photo' not in sends[-1]
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        print(f'{w}px: lampiran, inline, download, susulan, pengasingan teks/suara/sesi OK')
        ctx.close()
    ctx=browser.new_context()
    page=ctx.new_page()
    page.route(api,lambda route: route.fulfill(status=200,json={'available':False},headers={'Access-Control-Allow-Origin':'http://localhost:8000'}))
    page.goto('http://localhost:8000/qa')
    page.get_by_role('button',name='Buka akaun ujian').click()
    page.get_by_role('button',name='Tanya Copilot',exact=True).click()
    expect(page.locator('#cv-plus')).to_be_hidden()
    page.locator('#tulis').fill('Cipta poster jualan rekaan.')
    page.locator('#hantar').click()
    expect(page.locator('#log')).to_contain_text('Respons contoh: Fokus',timeout=14000)
    print('Disabled: standard chat remains available')
    ctx.close()
