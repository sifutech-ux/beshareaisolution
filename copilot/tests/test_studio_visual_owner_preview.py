import uuid
from unittest.mock import patch
from test_studio_visual_openai import OpenAIVisualTest, common, visual

class PreviewCase(OpenAIVisualTest):
    def configure_preview(self):
        self.configure_openai()
        cfg = patch.dict(visual.os.environ, {'COPILOT_VISUAL_MODE': 'owner-preview',
            'COPILOT_VISUAL_PILOT': 'owner-openai-fixture',
            'COPILOT_VISUAL_PREVIEW_OPENAI_KEY': 'sk-preview-fixture',
        })
        cfg.start()
        self.addCleanup(cfg.stop)

    def test_preview_rejects_smoke_key_and_ambient_key(self):
        self.configure_preview()
        p = {'COPILOT_VISUAL_PREVIEW_OPENAI_KEY':'', 'OPENAI_API_KEY':'sk-ambient-fixture'}
        with patch.dict(visual.os.environ, p), patch.object(visual,'call_openai') as send:
            self.assertFalse(self.call(auth=self.auth)[1]['available'])
            self.assertEqual(self.call('POST',self.payload,self.auth)[0],403)
            send.assert_not_called()

    def test_preview_covers_creation_edit_and_budget(self):
        self.configure_preview()
        self.assertEqual(self.call(auth=self.auth)[1]['remaining'],2)
        create = dict(self.payload, mode='create', brief='Cipta poster kedai rekaan.')
        create.pop('photo')
        edit = dict(self.payload, request_id=str(uuid.uuid4()), brief='Ubah latar kepada pastel.')
        with patch.object(visual,'call_openai',return_value=common.IMG) as send:
            self.assertEqual(self.call('POST',dict(create,ratio='9:16'),self.auth)[0],400)
            self.assertEqual(self.call('POST',edit,self.auth)[0],409)
            self.assertEqual(self.call('POST',create,self.auth)[0],200)
            self.assertEqual(self.call('POST',dict(create,request_id=str(uuid.uuid4())),self.auth)[0],409)
            self.assertEqual(self.call('POST',create,self.auth)[0],409)
            self.assertEqual(self.call('POST',edit,self.auth)[0],200)
            self.assertEqual(self.call('POST',dict(edit,request_id=str(uuid.uuid4())),self.auth)[0],429)
            self.assertEqual(send.call_count,2)
            self.assertEqual(send.call_args.args[1],'sk-preview-fixture')
        self.assertFalse(self.call(auth=self.auth)[1]['available'])

    def test_preview_blocks_other_users(self):
        self.configure_preview()
        approved=visual.os.environ['COPILOT_VISUAL_ALLOWLIST']
        self.assertIsNotNone(visual.settings(approved))
        self.assertIsNone(visual.settings('someone-else'))
        with patch.dict(visual.os.environ,{'COPILOT_VISUAL_ALLOWLIST': approved+',someone-else'}):
            self.assertIsNone(visual.settings(approved))
