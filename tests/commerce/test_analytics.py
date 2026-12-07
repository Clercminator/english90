import json
import os
import unittest
from datetime import datetime, timezone
from unittest.mock import patch
from uuid import uuid4

from server import analytics
from server import commerce
from test_commerce import DB, ENV, order, remote


class Analytics(unittest.TestCase):
    def setUp(self):
        self.environment = patch.dict(os.environ, {**ENV, 'ANALYTICS_ENABLED': 'true', 'VERCEL_ENV': 'production'})
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.visitor = str(uuid4())
        self.headers = {'origin': analytics.LANDING, 'content-type': 'application/json',
                        'cookie': f'e90_analytics_preference=yes; e90_analytics_visitor={self.visitor}'}
        self.event = {'id': str(uuid4()), 'name': 'page_viewed', 'at': datetime.now(timezone.utc).isoformat(),
                      'session': str(uuid4()), 'page': str(uuid4()), 'source': 'landing', 'route': 'landing',
                      'properties': {'device': 'mobile'}, 'attribution': {'last': {'utm_content': 'macalirvi_dm'}}}
        self.db = DB()

    def request(self, action, body, headers=None):
        return commerce.dispatch('POST', action, self.headers if headers is None else headers, {},
                                 json.dumps(body).encode(), '192.0.2.1', self.db)

    def send_event(self, **values):
        return self.request('analytics-events', {'version': 1, 'events': [self.event | values]})

    def test_validated_event_has_server_environment_and_no_personal_fields(self):
        self.send_event()
        event = self.db.calls[-1][1]['p_events'][0]
        self.assertEqual(event['environment'], 'production')
        self.assertEqual(event['visitor_id'], self.visitor)
        self.assertEqual(event['last_touch'], {'utm_content': 'macalirvi_dm'})
        self.assertIsNone(event['user_id'])
        for fields in ({'name': 'purchase_confirmed'}, {'user_id': str(uuid4())},
                       {'properties': {'email': 'student@example.com'}}, {'properties': {'device': 'made_up'}},
                       {'source': 'platform'}, {'route': '/pago/?token=private'}):
            with self.assertRaisesRegex(commerce.Problem, 'invalid_analytics'):
                self.send_event(**fields)

    def test_consent_origin_and_preview_boundaries(self):
        for changed, error in [({'cookie': ''}, 'analytics_consent_required'),
                               ({'sec-gpc': '1'}, 'analytics_consent_required'),
                               ({'origin': 'https://other.imrtech.xyz'}, 'analytics_unavailable')]:
            with self.assertRaisesRegex(commerce.Problem, error):
                self.request('analytics-events', {'version': 1, 'events': [self.event]}, self.headers | changed)
        with patch.dict(os.environ, {'VERCEL_ENV': 'preview', 'VERCEL_URL': 'preview.vercel.app'}):
            self.assertIsNone(analytics.analytics_mode(analytics.LANDING))
            self.assertEqual(analytics.analytics_mode('https://preview.vercel.app'), 'sandbox')

    def test_report_requires_verified_server_admin_claim_and_separates_environment(self):
        with self.assertRaisesRegex(commerce.Problem, 'authentication_required'):
            self.request('analytics-report', {})
        user = {'id': str(uuid4()), 'email_confirmed_at': '2026-12-01', 'user_metadata': {'english90_analytics_admin': True}}
        with patch.object(commerce, 'http', return_value=user):
            with self.assertRaisesRegex(commerce.Problem, 'forbidden'):
                self.request('analytics-report', {}, self.headers | {'authorization': 'Bearer fixture'})
        with (patch.object(commerce, 'http', return_value=user | {'app_metadata': {'english90_analytics_admin': True}}),
              patch.object(self.db, 'rpc', side_effect=[True, {'environment': 'production'}]) as rpc,
              patch.dict(os.environ, {'ANALYTICS_COMMERCE_ENABLED': 'false'})):
            report = self.request('analytics-report', {'days': 7, 'filters': {'campaign': 'english90_lanzamiento'}},
                                  self.headers | {'authorization': 'Bearer fixture'})
        self.assertFalse(report['commerce_linking_enabled'])
        rpc.assert_called_with('analytics_report', p_environment='production', p_days=7,
                               p_filters={'campaign': 'english90_lanzamiento'}, p_visitor=None)

    def test_production_checkout_keeps_campaign_but_links_only_when_commerce_analytics_enabled(self):
        body = {'email': 'buyer@example.com', 'consent': True, 'token': 'a' * 43,
                'analytics_session': self.event['session'], 'attribution': {'utm_source': 'instagram'}}
        def provider(_method, _path, payload, _key):
            return {'id': 'ORD01ABC', 'external_reference': payload['external_reference'],
                    'currency': 'CLP', 'total_amount': '59990', 'user_id': '123',
                    'checkout_url': 'https://www.mercadopago.cl/checkout/v1/redirect?order_id=ORD01ABC'}
        with (patch.dict(os.environ, {'COMMERCE_ENV': 'production'}),
              patch.object(commerce, 'enabled'),
              patch.object(commerce, 'mp', side_effect=provider)):
            for switch in ('false', 'true'):
                db = DB()
                with patch.dict(os.environ, {'ANALYTICS_COMMERCE_ENABLED': switch}):
                    commerce.checkout(db, body | {'key': str(uuid4())}, '192.0.2.1', self.headers)
                self.assertEqual(db.o['attribution'], body['attribution'])
                self.assertEqual(db.o.get('analytics_visitor_id'), self.visitor if switch == 'true' else None)

    def test_acquisition_only_production_does_not_add_refund_side_effect(self):
        existing = order() | {'environment': 'production', 'mp_order_id': 'ORD01ABC'}
        result = remote(existing)
        result.update(status='processed', status_detail='partially_refunded')
        result['transactions']['payments'][0]['refunded_amount'] = '15000.00'
        db = DB(existing)
        with (patch.dict(os.environ, {'ANALYTICS_COMMERCE_ENABLED': 'false', 'COMMERCE_ENV': 'production'}),
              patch.object(commerce, 'mp', return_value=result)):
            self.assertEqual(commerce.reconcile(db, existing), 'refunded')
        self.assertEqual([name for name, _ in db.calls], ['commerce_payment'])

    def test_refund_amount_uses_verified_provider_state(self):
        existing = order()
        result = remote(existing)
        result.update(status='processed', status_detail='partially_refunded')
        result['transactions']['payments'][0]['refunded_amount'] = '15000.00'
        db = DB(existing)
        with patch.object(commerce, 'mp', return_value=result):
            self.assertEqual(commerce.reconcile(db, existing), 'refunded')
        self.assertEqual(db.calls[0][0], 'commerce_payment')
        self.assertEqual(db.calls[1], ('analytics_record_refund', {
            'p_order': existing['id'], 'p_event': 'ORDTST123:1:processed:partially_refunded', 'p_amount': 15000,
        }))
