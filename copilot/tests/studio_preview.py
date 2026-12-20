"""Loopback-only QA; reuses real Copilot fixture, never sends requests to a model."""
import base64
import io
import os
from pathlib import Path
import sys
from unittest.mock import patch
from PIL import Image, ImageDraw

directory=Path(__file__).resolve().parent
sys.path.insert(0,str(directory))
sys.path.insert(0,str(directory.parent/'account'))
import pelanggan_studio_visual as visual
import preview

os.environ.update(COPILOT_VISUAL_ENABLED='1',COPILOT_VISUAL_GOOGLE_KEY='fixture',
                  COPILOT_VISUAL_MODEL='gemini-fixture',COPILOT_VISUAL_PILOT='browser-test',
                  COPILOT_VISUAL_ALLOWLIST=preview.account.read_token(preview.login['token'],preview.secret,int(preview.time.time())))
def fixture(model,key,payload):
    pic=Image.new('RGB',(600,600),'#2b193c')
    draw=ImageDraw.Draw(pic)
    for r in range(290,5,-1):
        f=1-r/290
        draw.ellipse((340-r,240-r,340+r,240+r),fill=(int(57+120*f),int(35+55*f),int(65+50*f)))
    draw.rounded_rectangle((239,104,440,385),43,fill='#ffeece')
    draw.rounded_rectangle((251,127,429,363),34,fill='#945746' if len(payload['contents'][0]['parts'])==1 else '#a87756')
    draw.rounded_rectangle((371,66,386,147),6,fill='#ffe6c9')
    for k in range(6):
        x=261+54*(k%3)
        y=139+56*(k//3)
        draw.rounded_rectangle((x,y,x+41,y+42),9,fill='#dca889')
    draw.text((25,31),'VISUAL SINTETIK - UJIAN TEMPATAN',fill='#ffffff')
    data=io.BytesIO();pic.save(data,format='PNG')
    return {'mime':'image/png','data':base64.b64encode(data.getvalue()).decode()}
with patch.object(visual,'call_model',fixture):
    import functools
    import threading
    from http.server import ThreadingHTTPServer
    root=directory.parents[1]
    for port,handler in [(8767,preview.akaun_pelayan.ikat(preview.connect,False)),(3210,preview.Advice)]:
        server=ThreadingHTTPServer(('127.0.0.1',port),handler)
        threading.Thread(target=server.serve_forever,daemon=True).start()
    ThreadingHTTPServer(('127.0.0.1',8000),functools.partial(preview.Front,directory=str(root))).serve_forever()
