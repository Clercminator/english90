"""Durable, best-effort operations email on the existing commerce worker."""
import json
import os
from datetime import datetime, timedelta
from uuid import uuid4

from server import commerce as c
from server.analytics import LANDING, campaign
from server.email_templates import admin_notification_email


TABLE = 'admin_notifications'


def settings(environment):
    if os.environ.get('ADMIN_NOTIFICATIONS_ENABLED') != 'true' or environment != os.environ.get('COMMERCE_ENV'):
        return None
    runtime = os.environ.get('VERCEL_ENV')
    if not ((environment == 'production' and runtime == 'production' and os.environ.get('SITE_URL', '').rstrip('/') == LANDING)
            or (environment == 'sandbox' and runtime == 'preview' and os.environ.get('ADMIN_NOTIFY_SANDBOX') == 'true')):
        return None
    try:
        recipients = list(dict.fromkeys(c.email(value.strip()) for value in c.env('ADMIN_NOTIFICATION_EMAILS').split(',')))
        since = datetime.fromisoformat(c.env('ADMIN_NOTIFICATIONS_START_AT').replace('Z', '+00:00'))
        if since.utcoffset() is not None and 1 <= len(recipients) <= 3:
            return recipients, since.isoformat()
    except (ValueError, c.Problem):
        pass
    return None


def masked_email(address):
    user, domain = address.split('@', 1)
    return user[0] + '***@' + domain


def health(db, environment):
    config = settings(environment)
    if not config:
        return {'enabled': False}
    recipients, since = config
    try:
        return {'enabled': True, 'recipients': [masked_email(email) for email in recipients],
                **db.rpc('commerce_admin_health', p_environment=environment, p_since=since)}
    except c.Problem:
        return {'enabled': True, 'unavailable': True}


def notification_payload(db, row, recipients):
    order = {}
    delivery = None
    first, last = {}, {}
    if row['order_id']:
        order = db.order(row['order_id'])
        if order['environment'] != row['environment']:
            raise c.Problem('notification_environment_mismatch', 409)
        deliveries = db.rest('guide_deliveries', select='status', order_id='eq.' + order['id'])
        delivery = deliveries[0]['status'] if deliveries else None
        if order.get('analytics_visitor_id'):
            filters = {'environment': 'eq.' + row['environment'], 'visitor_id': 'eq.' + order['analytics_visitor_id'],
                       'occurred_at': 'lte.' + order['created_at'], 'event_name': 'eq.page_viewed', 'limit': 1}
            for field, direction in [('first_touch', 'asc'), ('last_touch', 'desc')]:
                touches = db.rest('analytics_events', select=field, order='occurred_at.' + direction + ',event_id.' + direction,
                                  **filters, **{field: 'neq.{}'})
                if touches and field == 'first_touch':
                    first = campaign(touches[0][field])
                elif touches:
                    last = campaign(touches[0][field])
    content = admin_notification_email(
        kind=row['kind'], confirmed_at=row['created_at'], sandbox=row['environment']=='sandbox',
        dashboard=LANDING+'/cuenta/?view=analytics', support_email=c.env('SUPPORT_EMAIL'),
        order_id=order.get('id'), buyer=masked_email(order['customer_email']) if order else None,
        amount=order.get('amount_clp'), currency=order.get('currency'), method=order.get('payment_method'),
        delivery=delivery, attribution=campaign(order.get('attribution')), first=first, last=last,
    )
    return {'from': c.env('RESEND_FROM'), 'to': recipients, **content,
            'tags': [{'name': 'notification_id', 'value': row['id']}, {'name': 'kind', 'value': row['kind']}]}


def process(db, environment, only=None):
    config = settings(environment)
    if not config:
        return
    recipients, since = config
    try:
        run(db, environment, recipients, since, only)
    except Exception:
        # Preserve the worker and all commercial state. An expired lease is recoverable.
        print('english90_admin_worker_deferred', flush=True)


def run(db, environment, recipients, since, only):
    lease = str(uuid4())
    rows = db.rpc('commerce_admin_lease', p_environment=environment, p_since=since, p_lease=lease, p_only=only)
    if not rows:
        return
    row = rows[0]
    key = 'english90-admin/' + row['id']
    filters = {'id': 'eq.' + row['id'], 'environment': 'eq.' + environment, 'lease_id': 'eq.' + lease}

    def patch(**values):
        updated = db.rest(TABLE, 'PATCH', values, **filters)
        return updated[0] if updated else None

    def finish(**values):
        patch(lease_id=None, lease_until=None, **values)

    started = row.get('started_at')
    attempts = row['attempts']
    if attempts >= 6 or (started and c.now()-datetime.fromisoformat(started.replace('Z', '+00:00')) >= timedelta(hours=23)):
        finish(status='review', payload=None, last_error_code='notification_outcome_requires_review')
        return
    if not db.rpc('commerce_reserve_email', p_key=key, p_update=False):
        finish(last_error_code='email_budget_deferred', next_attempt_at=(c.now()+timedelta(hours=1)).isoformat())
        return
    attempt = patch(attempts=attempts+1, started_at=started or c.stamp())
    if not attempt:
        return
    try:
        payload = attempt.get('payload')
        if payload is None:
            payload = notification_payload(db, row, recipients)
            if not patch(payload=payload):
                return
        sent = c.http('POST', 'https://api.resend.com/emails', headers={
            'Authorization': 'Bearer ' + c.env('RESEND_API_KEY'), 'Idempotency-Key': key}, data=payload)
        finish(status='sent', email_id=sent['id'], sent_at=c.stamp(), payload=None, last_error_code=None)
        if sent.get('_quota'):
            db.rpc('commerce_observe_email', p_daily=sent['_quota'][0], p_monthly=sent['_quota'][1])
    except Exception as error:
        code = error.code if isinstance(error, c.Problem) and error.code in (
            'email_daily_quota_exceeded', 'email_monthly_quota_exceeded', 'provider_unavailable',
            'notification_environment_mismatch') else 'notification_send_failed'
        if code in ('email_daily_quota_exceeded', 'email_monthly_quota_exceeded') and not started:
            current = c.now()
            retry = (current+timedelta(days=1)).replace(hour=0,minute=5,second=0,microsecond=0)
            if code == 'email_monthly_quota_exceeded':
                retry = (current.replace(day=28)+timedelta(days=4)).replace(day=1,hour=0,minute=5,second=0,microsecond=0)
            finish(attempts=0, started_at=None, last_error_code=code, next_attempt_at=retry.isoformat())
            db.rpc('commerce_observe_email', p_daily=100 if code=='email_daily_quota_exceeded' else 0,
                   p_monthly=3000 if code=='email_monthly_quota_exceeded' else 0)
            return
        review = attempts+1 >= 6 or code == 'notification_environment_mismatch'
        finish(status='review' if review else 'pending', last_error_code=code,
               next_attempt_at=(c.now()+timedelta(minutes=min(240,5*2**attempts))).isoformat(),
               **({'payload': None} if review else {}))


def send_test(db, headers, raw, environment):
    user = c.verified_user(db, headers)
    if (user.get('app_metadata') or {}).get('english90_analytics_admin') is not True:
        raise c.Problem('forbidden', 403)
    if json.loads(raw or b'{}') != {}:
        raise c.Problem('invalid_input')
    if not settings(environment):
        raise c.Problem('notification_unavailable', 403)
    c.rate(db, user['id'], 'admin-notification-test-' + environment, 1, 3600)
    row = db.rest(TABLE, 'POST', {'kind':'test', 'environment':environment})[0]
    process(db, environment, row['id'])
    return {'queued': True}
