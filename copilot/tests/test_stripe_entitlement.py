import hashlib
import hmac
import json
import os
import sqlite3
import unittest
from unittest.mock import patch

import pelanggan_akses as access
from pelanggan_bil import Billing, BillingError, auto_access_enabled, exchange_webhook, schema, verify_event

NOW = 1800000000
PERIOD = 86400 * 30

class StripeRecords:
    def __init__(self, owner, product):
        self.subscription = {
            'id': 'sub_a', 'customer': 'cus_a', 'status': 'active', 'latest_invoice': 'in_a',
            'metadata': {'beshare_product': product, 'beshare_owner': owner, 'beshare_attempt': 'attempt'},
            'items': {'data': [{'price': 'price_product', 'quantity': 1,
                'current_period_start': NOW, 'current_period_end': NOW + PERIOD}]}}
        self.checkout = {'id': 'cs_a', 'subscription': 'sub_a', 'status': 'complete', 'customer': 'cus_a'}
        self.invoice = {'id':'in_a','status': 'paid', 'amount_paid': 6900, 'currency': 'myr',
            'payments': {'has_more':False,'data':[{'id':'inpay_a','invoice':'in_a',
                'livemode':False,'currency':'myr','status':'paid','amount_paid':6900,
                'payment':{'type':'payment_intent','payment_intent':'pi_a'}}]},
            'customer': 'cus_a', 'subscription': 'sub_a', 'lines': {'data': [
                {'price': 'price_product', 'period': {'end': NOW + PERIOD}}]}}
    def call(self, path, *args, **kwargs):
        return {'subscriptions/sub_a': self.subscription, 'checkout/sessions/cs_a': self.checkout,
                'invoices/in_a': self.invoice}[path]

class StripeEntitlements(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(':memory:')
        self.addCleanup(self.conn.close)
        self.conn.execute('CREATE TABLE pelanggan_akaun(id TEXT PRIMARY KEY,email TEXT)')
        self.conn.executemany('INSERT INTO pelanggan_akaun VALUES (?,?)',
                              [('a','a@example.invalid'), ('b','b@example.invalid')])
        access.schema(self.conn)
        schema(self.conn)
        for owner in ('a','b'):
            access.pending(self.conn.cursor(), '?', owner)
        self.use_product('marketing')
        self.env = patch.dict(os.environ, {'BESHARE_BILLING_ACCOUNT_ALLOWLIST': 'a,b'})
        self.env.start()
        self.addCleanup(self.env.stop)

    def use_product(self, product):
        self.product = product
        self.stripe = StripeRecords('a', product)
        self.service = Billing(self.conn, False, {'mode':'test', 'product':product, 'auto_access':True,
            'price':'price_product'}, self.stripe, NOW)
        self.conn.execute(f'INSERT INTO {product}_billing(owner,mode,customer,attempt,checkout) VALUES (?,?,?,?,?)',
                          ('a','test','cus_a','attempt','cs_a'))
        self.conn.commit()

    def grant(self, product=None, owner='a'):
        return self.conn.execute('SELECT state,until_at,source,revision FROM pelanggan_akses WHERE owner=? AND product=?',
                                 (owner, product or self.product)).fetchone()

    def event(self, event_id='evt_a', kind='invoice.paid'):
        return self.service.webhook({'id':event_id, 'type':kind, 'livemode':False,
            'data':{'object':{'customer':'cus_a','subscription':'sub_a'}}})

    def test_grants_only_correct_account_and_product_and_is_idempotent(self):
        self.assertFalse(access.allowed(self.conn,'?','a','marketing',NOW))
        self.event()
        self.assertEqual(self.grant(), ('paid', NOW + PERIOD, 'stripe_test', 2))
        self.assertTrue(access.allowed(self.conn,'?','a','marketing',NOW))
        self.assertEqual(self.grant('copilot')[0], 'pending')
        self.assertEqual(self.grant('marketing','b')[0], 'pending')
        self.assertTrue(self.event()['duplicate'])
        self.event('evt_repeated_same_invoice')
        self.assertEqual(self.grant()[3], 2)

    def test_renewal_and_failed_payment_and_cancellation(self):
        self.event()
        self.service.now += PERIOD - 3600
        self.stripe.subscription['items']['data'][0].update(current_period_start=NOW+PERIOD,current_period_end=NOW+2*PERIOD)
        self.stripe.invoice['lines']['data'][0]['period']['end'] = NOW+2*PERIOD
        self.stripe.invoice['status'] = 'open'
        self.stripe.subscription['status'] = 'past_due'
        self.event('evt_failure','invoice.payment_failed')
        self.assertEqual(self.grant()[1], NOW+PERIOD)
        self.assertFalse(access.allowed(self.conn,'?','a','marketing',NOW+PERIOD))
        self.stripe.invoice['status'] = 'paid'
        self.stripe.subscription['status'] = 'active'
        self.event('evt_renew')
        self.assertEqual(self.grant()[1], NOW+2*PERIOD)
        self.stripe.subscription.update(status='canceled', ended_at=self.service.now)
        self.event('evt_end','invoice.payment_failed')
        self.assertEqual(self.grant()[:2], ('pending',0))

    def test_live_checkout_key_never_attempts_a_portal_session(self):
        cfg = {'mode':'live', 'product':'copilot', 'auto_access':True,
               'price':'price_product', 'amount':4900, 'portal':'bpc_legacy'}
        self.conn.execute("INSERT INTO copilot_billing(owner,mode,customer) VALUES ('a','live','cus_live')")
        with patch.dict(os.environ, {'BESHARE_BILLING_ACCOUNT_ALLOWLIST':'*'}):
            billing = Billing(self.conn, False, cfg, self.stripe, NOW)
            self.assertFalse(billing.view('a')['portal_available'])
            self.assertEqual(billing.view('a')['trial_days'], 0)
            with self.assertRaisesRegex(BillingError, 'payment@beshareaisolution.com'):
                billing.portal('a')

    def test_wrong_product_or_zero_invoice_does_not_grant(self):
        self.stripe.invoice['amount_paid'] = 0
        self.event()
        self.assertEqual(self.grant()[0], 'pending')
        self.stripe.invoice['amount_paid'] = 6900
        self.stripe.subscription['metadata']['beshare_product'] = 'copilot'
        with self.assertRaises(BillingError):
            self.event('evt_bad')
        self.assertEqual(self.grant()[0], 'pending')

    def test_preserves_manual_override_and_sandbox_allowlist(self):
        for state in ('suspended','free','pending','paid'):
            with self.subTest(state=state):
                self.conn.execute("UPDATE pelanggan_akses SET source='admin',state=? WHERE owner='a' AND product='marketing'",(state,))
                self.conn.commit()
                self.event('evt_'+state)
                self.assertEqual(self.grant()[0], state)
        self.conn.execute("UPDATE pelanggan_akses SET source='default',state='pending' WHERE owner='a' AND product='marketing'")
        self.conn.commit()
        with patch.dict(os.environ, {'BESHARE_BILLING_ACCOUNT_ALLOWLIST':'b'}):
            self.event('evt_removed')
        self.assertEqual(self.grant()[0], 'pending')

    def test_legacy_cached_period_cannot_grant_without_a_new_confirmed_invoice(self):
        self.conn.execute("UPDATE marketing_billing SET paid_until=? WHERE owner='a'", (NOW + PERIOD,))
        self.conn.commit()
        self.stripe.invoice['amount_paid'] = 0
        self.event('evt_old_cache')
        self.assertEqual(self.grant()[0], 'pending')

    def test_manual_override_refuses_checkout_before_any_stripe_call(self):
        self.conn.execute("UPDATE pelanggan_akses SET source='admin' WHERE owner='a' AND product='marketing'")
        self.conn.commit()
        with self.assertRaises(BillingError) as error:
            self.service.checkout('a')
        self.assertEqual(error.exception.status, 403)

    def test_signed_webhook_selects_marketing_customer_binding(self):
        evt = {'id':'evt_marketing', 'type':'invoice.paid', 'livemode':False,
               'data':{'object':{'customer':'cus_a','subscription':'sub_a'}}}
        raw = json.dumps(evt).encode()
        secret = 'whsec_fixture'
        signature = hmac.new(secret.encode(), str(NOW).encode()+b'.'+raw, hashlib.sha256).hexdigest()
        with self.assertRaises(BillingError):
            verify_event(raw, f't={NOW},v1=bad', secret, False, NOW)
        with self.assertRaises(BillingError):
            verify_event(raw, f't={NOW},v1={signature}', secret, True, NOW)
        verified = verify_event(raw, f't={NOW},v1={signature}', secret, False, NOW)
        def choose(conn, postgres, cfg):
            self.assertEqual(cfg['product'], 'marketing')
            return self.service
        with patch('pelanggan_bil.Billing', side_effect=choose), patch(
            'pelanggan_bil.config', side_effect=lambda product: {'product':product}):
            self.assertTrue(exchange_webhook(self.conn,False,verified)['ok'])
        self.assertEqual(self.grant()[0], 'paid')
        self.assertEqual(self.grant('copilot')[0], 'pending')

    def test_manual_paid_invoice_or_mismatched_or_partial_collection_does_not_grant(self):
        invoice = self.stripe.invoice
        payment = invoice['payments']['data'][0]
        fields = [
            (invoice,'paid_out_of_band',True),
            (invoice,'payments',{'has_more':False,'data':[]}),
            (payment,'amount_paid',1000),
            (payment,'livemode',True),
            (payment,'invoice','in_other'),
            (payment,'payment',{'type':'payment_record','payment_record':'payrec_manual'}),
        ]
        for i,(obj,key,value) in enumerate(fields):
            old = obj.get(key)
            obj[key] = value
            self.event('evt_uncollected'+str(i))
            self.assertEqual(self.grant()[0], 'pending')
            obj[key] = old
        self.event('evt_collected')
        self.assertEqual(self.grant()[0], 'paid')

    def test_copilot_path_and_disabled_feature(self):
        self.use_product('copilot')
        self.service.cfg['auto_access'] = False
        self.event()
        self.assertEqual(self.grant()[0], 'pending')
        self.service.cfg['auto_access'] = True
        self.event('evt_copilot_enabled')
        self.assertEqual(self.grant()[0], 'paid')
        with patch.dict(os.environ, {'BESHARE_BILLING_AUTO_ACCESS':'true','BESHARE_BILLING_SANDBOX_AUTO_ACCESS':'false'}):
            self.assertFalse(auto_access_enabled('test'))

if __name__ == '__main__':
    unittest.main()
