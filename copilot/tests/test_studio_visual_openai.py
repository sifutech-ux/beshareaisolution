import base64
from concurrent.futures import ThreadPoolExecutor
from email import policy
from email.parser import BytesParser
import io
import json
import os
import uuid
from unittest.mock import patch

import test_studio_visual as common

visual = common.visual
JPEG = b'\xff\xd8\xff' + b'test fixture only; not a real photograph'
OPENAI = {'COPILOT_VISUAL_PROVIDER':'openai', 'COPILOT_VISUAL_MODE':'one-shot-combo',
          'COPILOT_VISUAL_MODEL':visual.OPENAI_MODEL, 'COPILOT_VISUAL_OPENAI_KEY':'sk-fixture-only',
          'COPILOT_VISUAL_PILOT':'smoke-openai-fixture'}


class OpenAIVisualTest(common.StudioVisualTest):
    def setUp(self):
        self.test_client = 'studio-' + str(uuid.uuid4())
        super().setUp()

    def call(self, method='GET', payload=None, auth='', path=visual.PATH):
        if path.endswith('/daftar'):
            payload = dict(payload, email=self.test_client + '@example.test')
        return common.account.dispatch(method, path, None, auth, json.dumps(payload or {}).encode(),
                                       self.connect, False, 'studio-fixture', self.test_client, common.T)

    def configure_openai(self):
        scope = patch.dict(os.environ, OPENAI)
        scope.start()
        self.addCleanup(scope.stop)
        self.grant()
        self.payload.update(mode='edit', kind='product', brief=visual.COMBO_BRIEF,
                            photo={'mime':'image/jpeg','data':base64.b64encode(JPEG).decode()})

    def test_openai_real_request_shape_through_copilot_route(self):
        self.configure_openai()
        provider_response = {'data':[{'b64_json':common.PNG}], 'usage':{'input_tokens':104,'output_tokens':400}}
        with patch.object(visual.urllib.request, 'build_opener') as opener:
            open_request=opener.return_value.open
            open_request.return_value=io.BytesIO(json.dumps(provider_response).encode())
            code, answer = self.call('POST',self.payload,self.auth)
            self.assertEqual((code,answer['image']),(200,common.IMG))
        req = open_request.call_args.args[0]
        self.assertEqual(req.full_url,'https://api.openai.com/v1/images/edits')
        self.assertEqual(req.method,'POST')
        self.assertEqual(req.get_header('Authorization'),'Bearer sk-fixture-only')
        parts = BytesParser(policy=policy.default).parsebytes(
            b'Content-Type: '+req.get_header('Content-type').encode()+b'\r\nMIME-Version: 1.0\r\n\r\n'+req.data)
        fields={part.get_param('name',header='content-disposition'):part.get_payload(decode=True)
                for part in parts.iter_parts()}
        self.assertEqual(fields['image[]'],JPEG)
        self.assertEqual(fields['model'],visual.OPENAI_MODEL.encode())
        self.assertEqual(fields['size'],b'1024x1024')
        self.assertEqual(fields['quality'],b'medium')
        self.assertEqual(fields['n'],b'1')
        self.assertIn(visual.COMBO_BRIEF.encode(),fields['prompt'])
        self.assertNotIn(b'sk-fixture-only',req.data)
        self.model.assert_not_called()

    def test_openai_once_and_never_falls_back_after_timeout(self):
        self.configure_openai()
        with patch.object(visual,'call_openai',side_effect=TimeoutError) as invoke:
            def hit(i):
                return self.call('POST',dict(self.payload,request_id=str(uuid.uuid4())),self.auth)[0]
            with ThreadPoolExecutor(max_workers=4) as pool:
                self.assertEqual(sorted(pool.map(hit,range(4))),[429,429,429,502])
            invoke.assert_called_once()
        self.model.assert_not_called()

    def test_openai_limited_scope_and_no_ambient_key(self):
        self.configure_openai()
        with patch.object(visual,'call_openai') as invoke:
            self.assertEqual(self.call('POST',dict(self.payload,brief='a different image'),self.auth)[0],400)
            self.assertEqual(self.call('POST',dict(self.payload,ratio='9:16'),self.auth)[0],400)
            with patch.dict(os.environ,{'COPILOT_VISUAL_OPENAI_KEY':'','OPENAI_API_KEY':'sk-chat-fixture','COPILOT_VISUAL_GOOGLE_KEY':'gemini-fixture'}):
                self.assertFalse(self.call(auth=self.auth)[1]['available'])
                self.assertEqual(self.call('POST',self.payload,self.auth)[0],403)
            invoke.assert_not_called()
        self.model.assert_not_called()
