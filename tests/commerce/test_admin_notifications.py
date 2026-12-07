import os
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from server import admin_notifications as notify
from server import commerce as c
from test_commerce import ENV


class AdminNotifications(unittest.TestCase):
    def setUp(self):
        self.config = patch.dict(os.environ, ENV | {
            'COMMERCE_ENV': 'production', 'VERCEL_ENV': 'production', 'SITE_URL': notify.LANDING,
            'ADMIN_NOTIFICATIONS_ENABLED': 'true', 'ADMIN_NOTIFICATION_EMAILS': 'davidclerc@imrtech.xyz',
            'ADMIN_NOTIFICATIONS_START_AT': '2026-12-06T00:00:00Z',
        })
        self.config.start()
        self.addCleanup(self.config.stop)

    def test_test_action_requires_verified_admin_and_has_no_order_side_effects(self):
        db = Mock()
        db.rest.return_value = [{'id': str(uuid4())}]
        with patch.object(c, 'verified_user', return_value={'id': 'ordinary', 'user_metadata': {'english90_analytics_admin': True}}):
            with self.assertRaisesRegex(c.Problem, 'forbidden'):
                notify.send_test(db, {}, b'{}', 'production')
        db.rest.assert_not_called()
        user = {'id': 'admin', 'app_metadata': {'english90_analytics_admin': True}}
        with patch.object(c, 'verified_user', return_value=user), patch.object(notify, 'process') as process:
            self.assertEqual(notify.send_test(db, {}, b'{}', 'production'), {'queued': True})
        db.rest.assert_called_once_with('admin_notifications', 'POST', {'kind':'test', 'environment':'production'})
        process.assert_called_once()

    def test_sandbox_requires_separate_explicit_activation(self):
        self.assertIsNone(notify.settings('sandbox'))
        with patch.dict(os.environ, {'COMMERCE_ENV':'sandbox','VERCEL_ENV':'preview','ADMIN_NOTIFY_SANDBOX':'false'}):
            self.assertIsNone(notify.settings('sandbox'))
        with patch.dict(os.environ, {'COMMERCE_ENV':'sandbox','VERCEL_ENV':'preview','ADMIN_NOTIFY_SANDBOX':'true'}):
            self.assertTrue(notify.settings('sandbox'))

    def test_send_timeout_is_retried_with_identical_payload_and_key(self):
        row = {'id':str(uuid4()), 'order_id':None, 'environment':'production', 'kind':'test',
               'created_at':c.stamp(), 'attempts':0, 'started_at':None, 'payload':None}
        db = Mock()
        db.rpc.side_effect = lambda name, **_: [row.copy()] if name=='commerce_admin_lease' else True

        def store(_table, _method, values, **_filters):
            row.update(values)
            return [row.copy()]

        db.rest.side_effect = store
        with patch.object(c, 'http', side_effect=[c.Problem('provider_unavailable',502), {'id':'resend-fixture'}]) as send:
            notify.process(db, 'production')
            self.assertEqual(row['status'], 'pending')
            self.assertEqual(row['attempts'], 1)
            notify.process(db, 'production')
            self.assertEqual(send.call_args_list[0], send.call_args_list[1])
        self.assertEqual(row['email_id'], 'resend-fixture')
        self.assertEqual(row['status'], 'sent')
        self.assertIsNone(row['payload'])

    def test_sale_payload_without_analytics_keeps_amount_and_masks_customer(self):
        db = Mock()
        order_id = str(uuid4())
        db.order.return_value = {'id':order_id, 'environment':'production', 'customer_email':'buyer@example.org',
                                 'amount_clp':34000, 'currency':'CLP', 'payment_method':'transfer'}
        db.rest.return_value = []
        payload = notify.notification_payload(db, {'kind':'sale', 'id':str(uuid4()), 'order_id':order_id,
                                              'environment':'production', 'created_at':c.stamp()}, ['davidclerc@imrtech.xyz'])
        self.assertIn('$34.000 CLP', payload['subject'])
        self.assertIn('b***@example.org', payload['text'])
        self.assertNotIn('buyer@example.org', payload['text'] + payload['html'])
        self.assertNotIn('Último contacto', payload['text'])
