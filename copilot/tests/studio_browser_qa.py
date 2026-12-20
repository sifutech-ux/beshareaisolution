from pathlib import Path
from playwright.sync_api import sync_playwright,expect
from PIL import Image
import json,time
root=Path(__file__).resolve().parents[2]
out=root.parent/'studio-visual-handoff'
out.mkdir(exist_ok=True)
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=__import__('os').environ.get('STUDIO_CHROMIUM'),args=['--no-sandbox','--no-proxy-server'])
    for w in (1366,390):
        ctx=browser.new_context(viewport={'width':w,'height':1000},accept_downloads=True)
        page=ctx.new_page()
        page.goto('http://localhost:8000/qa')
        page.get_by_role('button',name='Buka akaun ujian').click()
        op=page.get_by_role('button',name='Studio Visual',exact=True)
        op.click()
        d=page.get_by_role('dialog',name='Studio Visual')
        expect(d).to_be_visible()
        page.get_by_role('button',name='Cuba contoh poster').click()
        page.locator('#sv-price').fill('RM10.00')
        page.locator('#sv-ratio').select_option('4:5')
        expect(page.locator('#sv-canvas')).to_have_attribute('height','1350')
        with page.expect_download() as dl:
            page.get_by_role('button',name='Muat turun PNG').click()
        with Image.open(dl.value.path()) as png: assert png.size==(1080,1350)
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        if w==1366:
            page.screenshot(path=str(out/'Studio-Visual-Copilot.png'))
            page.locator('#sv-brief').fill('Poster latte ais dengan latar gelap.')
            expect(page.locator('#sv-generate')).to_be_enabled()
            page.locator('#sv-generate').click()
            expect(page.locator('#sv-status')).to_have_text('Visual siap. Semak produk, tajuk dan harga sebelum muat turun.',timeout=14000)
            expect(page.locator('#sv-limit')).to_contain_text('berbaki: 2')
            page.locator('#sv-mode').select_option('edit')
            page.locator('#sv-brief').fill('Kekalkan produk, tukar latar dan tona.')
            page.locator('#sv-generate').click()
            expect(page.locator('#sv-limit')).to_contain_text('berbaki: 1',timeout=14000)
            expect(page.locator('#sv-status')).to_have_text('Visual siap. Semak produk, tajuk dan harga sebelum muat turun.')
            orig=out/'contoh-gambar-asal.jpg'
            Image.new('RGB',(200,200),'#cc92ee').save(orig)
            page.locator('#sv-photo').set_input_files(str(orig))
            page.locator('#sv-generate').click()
            expect(page.locator('#sv-status')).to_have_text('Visual siap. Semak produk, tajuk dan harga sebelum muat turun.',timeout=14000)
            expect(page.locator('#sv-generate')).to_be_disabled()
            orig.unlink()
        page.get_by_role('button',name='Buka Edit senarai harga').click()
        expect(page.get_by_role('dialog',name='Edit senarai harga')).to_be_visible()
        print(f'{w}: poster, export PNG, price-list shortcut OK')
        ctx.close()
