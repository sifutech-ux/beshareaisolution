import base64
import json
import os
import sqlite3
import tempfile
import unittest
import uuid
from unittest.mock import patch

import pelanggan_akaun as account
import pelanggan_studio_visual as visual
from access_fixture import grant_existing

PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lZkAAAAASUVORK5CYII='
IMG = {'mime':'image/png','data':PNG}
T = 1795450000


class StudioVisualTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.connect = lambda: sqlite3.connect(tmp.name+'/db',timeout=15)
        _, u = self.call('POST', {'email':'visual@example.test','password':'fixture-password'}, path='/api/akaun/daftar')
        self.auth = 'Bearer ' + u['token']
        owner = account.read_token(u['token'],'studio-fixture',T)
        cfg = patch.dict(os.environ,{'COPILOT_VISUAL_ENABLED':'1','COPILOT_VISUAL_GOOGLE_KEY':'dummy',
                                     'COPILOT_VISUAL_MODEL':'gemini-dummy','COPILOT_VISUAL_PILOT':'qa',
                                     'COPILOT_VISUAL_ALLOWLIST':owner})
        cfg.start()
        self.addCleanup(cfg.stop)
        fake = patch.object(visual, 'call_model', return_value=IMG)
        self.model = fake.start()
        self.addCleanup(fake.stop)
        self.payload = {'request_id':str(uuid.uuid4()),'brief':'Latte ais','mode':'create','ratio':'1:1','kind':'poster'}

    def call(self, method='GET', payload=None, auth='', path=visual.PATH):
        return account.dispatch(method,path,None,auth,json.dumps(payload or {}).encode(),
                                self.connect,False,'studio-fixture','studio-test',T)

    def grant(self, product='copilot'):
        with self.connect() as c:
            grant_existing(c,product)

    def test_requires_correct_product_and_allowlist(self):
        self.assertEqual(self.call()[0],401)
        self.grant('marketing')
        self.assertEqual(self.call(auth=self.auth)[0],402)
        self.grant()
        with patch.dict(os.environ,{'COPILOT_VISUAL_ALLOWLIST':'someone-else'}):
            self.assertFalse(self.call(auth=self.auth)[1]['available'])
            self.assertEqual(self.call('POST',self.payload,self.auth)[0],403)
        with patch.dict(os.environ,{'COPILOT_VISUAL_ENABLED':'0'}):
            self.assertEqual(self.call('POST',self.payload,self.auth)[0],403)
        self.model.assert_not_called()

    def test_create_revision_and_no_double_charging(self):
        self.grant()
        self.assertEqual(self.call(auth=self.auth)[1]['remaining'],3)
        code,data = self.call('POST',self.payload,self.auth)
        self.assertEqual((code,data['image']),(200,IMG))
        self.assertEqual(self.call('POST',self.payload,self.auth)[0],409)
        self.assertEqual(self.model.call_count,1)
        jpg = base64.b64encode(b'\xff\xd8\xff' + b'fictional sample for format checks').decode()
        edit = dict(self.payload, mode='edit',ratio='4:5',request_id=str(uuid.uuid4()),photo={'mime':'image/jpeg','data':jpg})
        self.assertEqual(self.call('POST',edit,self.auth)[0],200)
        outbound=self.model.call_args.args[2]
        self.assertEqual(outbound['contents'][0]['parts'][0]['inlineData']['data'],jpg)
        self.assertEqual(outbound['generationConfig']['imageConfig']['aspectRatio'],'4:5')
        self.assertEqual(self.call(auth=self.auth)[1]['remaining'],1)

    def test_deny_bad_image_and_bound_failed_requests(self):
        self.grant()
        bad=dict(self.payload,mode='edit',photo={'mime':'image/jpeg','data':PNG})
        self.assertEqual(self.call('POST',bad,self.auth)[0],400)
        self.model.assert_not_called()
        self.model.side_effect=TimeoutError
        for _ in range(3):
            self.assertEqual(self.call('POST',dict(self.payload,request_id=str(uuid.uuid4())),self.auth)[0],502)
        self.assertEqual(self.call('POST',dict(self.payload,request_id=str(uuid.uuid4())),self.auth)[0],429)
        self.assertEqual(self.call(auth=self.auth)[1]['remaining'],0)
        self.assertEqual(self.model.call_count,3)

    def test_extract_only_image_bytes(self):
        answer={'candidates':[{'content':{'parts':[{'text':'ignored'},{'inlineData':{'mimeType':'image/png','data':PNG}}]}}]}
        self.assertEqual(visual.extract(answer),IMG)
        with self.assertRaises(ValueError):
            visual.extract({'candidates':[{'content':{'parts':[{'text':'no image'}]}}]})

    def test_concurrent_owner_bound(self):
        from concurrent.futures import ThreadPoolExecutor
        self.grant()
        def hit(i):
            return self.call('POST',dict(self.payload,request_id=str(uuid.uuid4())),self.auth)[0]
        with ThreadPoolExecutor(max_workers=6) as pool:
            self.assertEqual(sorted(pool.map(hit, range(6))),[200,200,200,429,429,429])
        self.assertEqual(self.model.call_count,3)

    def test_one_shot_rejects_other_request_and_locks_after_failure(self):
        from concurrent.futures import ThreadPoolExecutor
        self.grant()
        self.model.side_effect = TimeoutError
        with patch.dict(os.environ, {'COPILOT_VISUAL_MODE':'one-shot-latte',
                                    'COPILOT_VISUAL_MODEL':visual.SMOKE_MODEL,
                                    'COPILOT_VISUAL_PILOT':'smoke-latte'}):
            self.assertEqual(self.call(auth=self.auth)[1]['remaining'],1)
            self.assertEqual(self.call('POST',self.payload,self.auth)[0],400)
            self.model.assert_not_called()
            approved = dict(self.payload,brief=visual.SMOKE_BRIEF)
            self.assertEqual(self.call('POST',dict(approved,ratio='9:16'),self.auth)[0],400)
            self.model.assert_not_called()
            def hit(i):
                return self.call('POST',dict(approved,request_id=str(uuid.uuid4())),self.auth)[0]
            with ThreadPoolExecutor(max_workers=4) as pool:
                self.assertEqual(sorted(pool.map(hit, range(4))),[429,429,429,502])
            self.model.assert_called_once()
            self.assertEqual(self.model.call_args.args[2]['generationConfig']['imageConfig']['imageSize'],'1K')
            self.assertEqual(self.call(auth=self.auth)[1]['remaining'],0)

    def test_one_shot_wrong_model_or_shared_allowlist_fails_closed(self):
        self.grant()
        with patch.dict(os.environ, {'COPILOT_VISUAL_MODE':'one-shot-latte','COPILOT_VISUAL_PILOT':'smoke-latte'}):
            self.assertFalse(self.call(auth=self.auth)[1]['available'])
            owners = os.environ['COPILOT_VISUAL_ALLOWLIST'] + ',another-owner'
            with patch.dict(os.environ, {'COPILOT_VISUAL_MODEL':visual.SMOKE_MODEL,'COPILOT_VISUAL_ALLOWLIST':owners}):
                self.assertFalse(self.call(auth=self.auth)[1]['available'])
                self.assertEqual(self.call('POST',self.payload,self.auth)[0],403)
        self.model.assert_not_called()
