import base64
import json
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
import uuid
from datetime import datetime

import pelanggan_studio_launch as launch
import pelanggan_akaun as account
import pelanggan_studio_visual as visual

class LaunchTest(unittest.TestCase):
    def setUp(self):
        area = tempfile.TemporaryDirectory()
        self.addCleanup(area.cleanup)
        self.db = str(Path(area.name)/'fixture.sqlite')
        secret = Path(area.name)/'fixture'
        secret.write_text('mock-visual-launch-key-never-sent-to-provider')
        self.start = int(datetime.fromisoformat('2026-12-29T00:00:00+08:00').timestamp())
        self.free = [f'{n:032x}' for n in range(1,4)]
        self.paid, self.nonexception, self.pending, self.expired = (f'{n:032x}' for n in range(10,14))
        config = patch.dict(os.environ, {
            'COPILOT_VISUAL_LAUNCH_ENABLED':'1','COPILOT_VISUAL_LAUNCH_START':str(self.start),
            'COPILOT_VISUAL_LAUNCH_BUDGET_MICRO_USD':'5000000','COPILOT_VISUAL_LAUNCH_MAX_ATTEMPTS':'100',
            'COPILOT_VISUAL_LAUNCH_ID':'launch-fixture',
            'COPILOT_VISUAL_LAUNCH_COMPLIMENTARY_IDS':','.join(self.free),
            'COPILOT_VISUAL_LAUNCH_OPENAI_KEY_FILE':str(secret),
            'COPILOT_VISUAL_OPENAI_ORGANIZATION':'org-fixture','COPILOT_VISUAL_OPENAI_PROJECT':'proj_fixture',
        }, clear=True)
        config.start()
        self.addCleanup(config.stop)
        with self.connect() as c:
            c.execute('CREATE TABLE pelanggan_akses(owner TEXT,product TEXT,state TEXT,until_at INTEGER)')
            c.executemany('INSERT INTO pelanggan_akses VALUES (?,?,?,?)',
                [(o,'copilot','free',0) for o in [*self.free,self.nonexception]]+
                [(self.paid,'copilot','paid',self.start+launch.WEEK+10),
                 (self.pending,'copilot','pending',0),
                 (self.expired,'copilot','paid',self.start-1),
                 (self.expired,'marketing','paid',self.start+launch.WEEK+10)])
            launch.schema(c)
        self.sample = {'mime':'image/png','data':'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/ax53eUAAAAASUVORK5CYII='}
        self.provider = patch.object(launch,'call_openai',return_value=(self.sample,{'input_tokens':16,'output_tokens':405}))
        self.mock = self.provider.start()
        self.addCleanup(self.provider.stop)
    def connect(self):
        return sqlite3.connect(self.db, timeout=15)
    def call(self, owner, method='GET', payload=None, stamp=None):
        with self.connect() as c:
            return launch.dispatch(method,c,False,owner,payload or {},self.start+1 if stamp is None else stamp)
    def req(self, edit=False):
        req = {'request_id':str(uuid.uuid4()),'mode':'edit' if edit else 'create','ratio':'1:1','kind':'product','brief':'Synthetic test visual'}
        if edit:
            req['photo']={'mime':'image/jpeg','data':base64.b64encode(bytes([255,216,255])+b'synthetic fixture').decode()}
        return req
    def test_all_three_exemptions_and_normal_paid(self):
        for owner in self.free + [self.paid]:
            self.assertTrue(self.call(owner)[1]['available'])
            self.assertEqual(self.call(owner)[1]['remaining'],10)
        for owner in [self.nonexception,self.pending,self.expired]:
            self.assertFalse(self.call(owner)[1]['available'])
            self.assertEqual(self.call(owner,'POST',self.req())[0],403)
        self.mock.assert_not_called()
        with self.connect() as c:
            c.execute("UPDATE pelanggan_akses SET state='suspended' WHERE owner=?", (self.free[0],))
        self.assertEqual(self.call(self.free[0],'POST',self.req())[0],403)
    def test_explicit_file_and_exact_three_required(self):
        with patch.dict(os.environ, {'COPILOT_VISUAL_LAUNCH_OPENAI_KEY_FILE':'/nonexistent-fixture',
                                     'COPILOT_VISUAL_PREVIEW_OPENAI_KEY':'not-an-authorized-launch-key'}):
            self.assertEqual(self.call(self.paid,'POST',self.req())[0],403)
        with patch.dict(os.environ, {'COPILOT_VISUAL_LAUNCH_COMPLIMENTARY_IDS':self.free[0]}):
            self.assertEqual(self.call(self.paid,'POST',self.req())[0],403)
        self.mock.assert_not_called()
    def test_credits_reset_in_malaysia_timezone(self):
        for i in range(10):
            self.assertEqual(self.call(self.paid,'POST',self.req(edit=i%2==1))[1]['remaining'],9-i)
        self.assertEqual(self.call(self.paid,'POST',self.req())[0],429)
        self.assertEqual(self.call(self.paid,stamp=self.start+3*86400)[1]['remaining'],10)
        self.assertTrue(self.call(self.paid,stamp=self.start+3*86400)[1]['available'])
        self.assertEqual(self.mock.call_count,10)
    def test_launch_window_and_request_cap(self):
        with patch.dict(os.environ, {'COPILOT_VISUAL_LAUNCH_MAX_ATTEMPTS':'2'}):
            self.assertEqual(self.call(self.paid,'POST',self.req(),stamp=self.start-1)[0],429)
            duplicate = self.req()
            self.assertEqual(self.call(self.paid,'POST',duplicate)[0],200)
            self.assertEqual(self.call(self.paid,'POST',duplicate)[0],409)
            self.assertEqual(self.call(self.free[2],'POST',self.req(edit=True))[0],200)
            self.assertEqual(self.call(self.free[2],'POST',self.req())[0],429)
            self.assertEqual(self.call(self.free[2])[1]['reason'],'paused')
        self.assertEqual(self.call(self.paid,'POST',self.req(),stamp=self.start+launch.WEEK)[0],429)
        self.assertEqual(self.mock.call_count,2)
    def test_budget_reserves_unconfirmed_and_adds_measured(self):
        with patch.dict(os.environ, {'COPILOT_VISUAL_LAUNCH_BUDGET_MICRO_USD':str(launch.SEN+12_278)}):
            self.assertEqual(self.call(self.paid,'POST',self.req())[0],200)
            self.mock.side_effect=TimeoutError
            self.assertEqual(self.call(self.paid,'POST',self.req())[0],502)
            self.assertEqual(self.call(self.paid,'POST',self.req())[0],429)
            self.assertEqual(self.mock.call_count,2)
        with self.connect() as c:
            self.assertEqual(c.execute('SELECT attempts,reserved FROM studio_launch_budget').fetchone(),(2,12_278+launch.SEN))
    def test_parallel_cap_stops_fourth_dispatch(self):
        self.mock.return_value = self.sample, None
        with patch.dict(os.environ, {'COPILOT_VISUAL_LAUNCH_BUDGET_MICRO_USD':str(3*launch.SEN)}):
            with ThreadPoolExecutor(max_workers=8) as pool:
                result=list(pool.map(lambda _: self.call(self.paid,'POST',self.req())[0],range(8)))
        self.assertEqual(result.count(200),3)
        self.assertEqual(result.count(429),5)
        self.assertEqual(self.mock.call_count,3)

    def test_signed_account_endpoint_no_billing_changes(self):
        with tempfile.TemporaryDirectory() as d:
            def conn():
                return sqlite3.connect(str(Path(d)/'application.sqlite'),timeout=15)
            def route(method,path,data=None,token=None):
                with patch('time.time', return_value=self.start+1):
                    return account.dispatch(method,path,None,'Bearer '+token if token else '',
                                            json.dumps(data or {}).encode(),conn,False,'launch-fixture',
                                            'launch-route',self.start+1)
            code, u = route('POST','/api/akaun/daftar',{'email':'synthetic@example.test','password':'not-a-real-password'})
            self.assertIn(code,(200,201))
            token=u['token']
            with conn() as c:
                launch.schema(c)
                c.execute("UPDATE pelanggan_akses SET state='free' WHERE product='copilot'")
                owner=c.execute('SELECT id FROM pelanggan_akaun').fetchone()[0]
                before=list(c.execute('SELECT * FROM pelanggan_akses'))
            self.assertEqual(route('GET',visual.PATH)[0],401)
            self.assertFalse(route('GET',visual.PATH,token=token)[1]['available'])
            with patch.dict(os.environ, {'COPILOT_VISUAL_LAUNCH_COMPLIMENTARY_IDS':','.join([owner]+self.free[1:])}):
                self.assertTrue(route('GET',visual.PATH,token=token)[1]['eligible'])
                self.assertEqual(route('POST',visual.PATH,self.req(),token)[1]['remaining'],9)
                self.assertEqual(route('GET','/api/akaun/copilot/sesi',token=token)[0],200)
            with conn() as c:
                self.assertEqual(list(c.execute('SELECT * FROM pelanggan_akses')),before)
