"""Validation and authorization for first-party analytics requests."""
import json
import os
import re
from datetime import datetime, timedelta, timezone
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from urllib.parse import urlparse
from uuid import UUID


CATALOG = json.loads(Path(__file__).with_name('analytics_events.json').read_text(encoding='utf-8'))
LANDING = 'https://english90-landing.imrtech.xyz'
PLATFORM = 'https://english90.imrtech.xyz'
CAMPAIGN_KEYS = {'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'}
ROUTES = {
    'landing', 'payment', 'account', 'home', 'daily', 'day', 'guide', 'plan', 'cards',
    'situations', 'challenge', 'routes', 'assessments', 'ai', 'progress', 'info',
    'privacy', 'cookies', 'contact', 'terms', 'article',
}
NUMBERS = {'duration': (2, 60), 'day': (1, 90), 'score': (0, 100), 'milliseconds': (0, 120000)}
OPTIONAL = {'active_time_recorded': {'section'}, 'activity_completed': {'day', 'score', 'difficulty'}}
LABELS = {
    'section': {'hero', 'purchase', 'benefits', 'footer'},
    'tool': {'daily', 'cards', 'challenge', 'routes', 'assessments', 'guide', 'situations', 'ai'},
    'activity': {'daily', 'assessment', 'translation', 'recall', 'completion', 'ordering', 'timed', 'listening', 'reading'},
    'placement': {'hero', 'purchase', 'whatsapp'},
    'metric': {'navigation_load'},
}


def campaign(value):
    if not isinstance(value, dict):
        return {}
    return {key: item.lower() for key, item in value.items() if key in CAMPAIGN_KEYS
            and isinstance(item, str) and re.fullmatch(r'[a-zA-Z0-9_.-]{1,100}', item)}


def analytics_mode(origin):
    if os.environ.get('ANALYTICS_ENABLED') != 'true':
        return None
    vercel = os.environ.get('VERCEL_ENV')
    if vercel == 'production':
        return 'production' if origin in (LANDING, PLATFORM) else None
    if vercel == 'preview':
        origins = {'https://' + os.environ.get(key, '') for key in ('VERCEL_URL', 'VERCEL_BRANCH_URL')}
        if origin and origin in origins and urlparse(origin).hostname and origin not in (LANDING, PLATFORM):
            return 'sandbox'
    return None


def commerce_analytics_enabled(mode):
    return os.environ.get('ANALYTICS_ENABLED') == 'true' and (
        mode == 'sandbox' or (
            mode == 'production' and os.environ.get('ANALYTICS_COMMERCE_ENABLED') == 'true'
        )
    )


def parse_uuid(value):
    if not isinstance(value, str) or len(value) != 36:
        raise ValueError()
    result = UUID(value)
    if result.version != 4 or str(result) != value:
        raise ValueError()
    return value


def visitor_cookie(headers):
    cookies = SimpleCookie()
    try:
        cookies.load(headers.get('cookie', ''))
        if cookies['e90_analytics_preference'].value == 'yes' and headers.get('sec-gpc') != '1':
            return parse_uuid(cookies['e90_analytics_visitor'].value)
    except (CookieError, KeyError, ValueError):
        pass
    return None


def valid_property(kind, value):
    if kind in NUMBERS:
        minimum, maximum = NUMBERS[kind]
        return type(value) is int and minimum <= value <= maximum
    if kind == 'milestone':
        return type(value) is int and value in (25, 50, 75, 90, 100)
    if kind == 'boolean':
        return type(value) is bool
    if kind == 'device':
        return value in ('mobile', 'tablet', 'desktop')
    if kind == 'field':
        return value in ('email', 'terms')
    if kind == 'rating':
        return value in ('forgotten', 'difficult', 'known')
    if kind == 'difficulty':
        return value in ('gentle', 'standard', 'challenge')
    return isinstance(value, str) and bool(re.fullmatch(r'[a-z0-9_-]{1,40}', value))


def validate_batch(body, origin, mode, visitor, received, user_id=None):
    if set(body) != {'version', 'events'} or type(body['version']) is not int or body['version'] != 1:
        raise ValueError()
    events = body['events']
    if not isinstance(events, list) or not 1 <= len(events) <= 20:
        raise ValueError()
    result = []
    for event in events:
        required = {'id', 'name', 'at', 'session', 'page', 'source', 'route', 'properties'}
        if not isinstance(event, dict) or not required <= set(event) <= required | {'attribution'}:
            raise ValueError()
        name, source, route = event['name'], event['source'], event['route']
        if name not in CATALOG or route not in ROUTES or source not in ('landing', 'platform'):
            raise ValueError()
        if mode == 'production' and source != ('landing' if origin == LANDING else 'platform'):
            raise ValueError()
        props = event['properties']
        rules = CATALOG[name]
        if not isinstance(props, dict) or not set(rules) - OPTIONAL.get(name, set()) <= set(props) <= set(rules):
            raise ValueError()
        if any(not valid_property(rules[key], value) for key, value in props.items()):
            raise ValueError()
        if any(props[key] not in LABELS[key] for key in props.keys() & LABELS.keys()):
            raise ValueError()
        if name == 'account_authenticated' and (route != 'account' or not user_id):
            continue
        occurred = datetime.fromisoformat(event['at'])
        if not occurred.tzinfo or not received - timedelta(minutes=30) <= occurred <= received + timedelta(minutes=2):
            raise ValueError()
        touches = event.get('attribution', {})
        if not isinstance(touches, dict) or set(touches) - {'first', 'last'} or (touches and name != 'page_viewed'):
            raise ValueError()
        result.append({
            'event_id': parse_uuid(event['id']), 'event_name': name, 'schema_version': 1,
            'occurred_at': min(occurred, received).isoformat(), 'visitor_id': visitor,
            'session_id': parse_uuid(event['session']), 'page_view_id': parse_uuid(event['page']),
            'user_id': user_id if name == 'account_authenticated' else None,
            'source': source, 'environment': mode, 'route': route, 'properties': props,
            'first_touch': campaign(touches.get('first')), 'last_touch': campaign(touches.get('last')),
            'release_version': os.environ.get('VERCEL_GIT_COMMIT_SHA', '')[:40] or None,
        })
    return result


def dispatch_analytics(action, db, headers, raw, ip, problem, auth_user, rate):
    origin = headers.get('origin')
    mode = analytics_mode(origin)
    if not mode:
        raise problem('analytics_unavailable', 403)
    if len(raw) > 16000:
        raise problem('request_too_large', 413)
    if headers.get('content-type', '').split(';', 1)[0].lower() != 'application/json':
        raise problem('invalid_analytics', 415)
    try:
        body = json.loads(raw)
    except (ValueError, UnicodeError):
        raise problem('invalid_analytics') from None
    if not isinstance(body, dict):
        raise problem('invalid_analytics')
    if action == 'analytics-report':
        user = auth_user(db, headers)
        if (user.get('app_metadata') or {}).get('english90_analytics_admin') is not True:
            raise problem('forbidden', 403)
        rate(db, user['id'], 'analytics-report', 45, 60)
        days = body.get('days', 30)
        visitor = body.get('visitor')
        filters = body.get('filters', {})
        allowed = {'source', 'medium', 'campaign', 'content', 'term', 'device', 'site', 'release', 'path', 'audience'}
        if (set(body) - {'days', 'visitor', 'filters'} or type(days) is not int or not 1 <= days <= 90
                or not isinstance(filters, dict) or set(filters) - allowed or any(
                    not isinstance(value, str) or not re.fullmatch(r'[a-zA-Z0-9_.-]{1,100}', value)
                    for value in filters.values())):
            raise problem('invalid_analytics')
        if any(filters.get(key) not in values for key, values in {
            'site': {None, 'landing', 'platform'}, 'device': {None, 'mobile', 'tablet', 'desktop'},
            'audience': {None, 'paid', 'free'},
        }.items()):
            raise problem('invalid_analytics')
        if visitor:
            visitor = parse_uuid(visitor)
        report = db.rpc('analytics_report', p_environment=mode, p_days=days, p_filters=filters, p_visitor=visitor)
        from server.admin_notifications import health
        return {**report, 'commerce_linking_enabled': commerce_analytics_enabled(mode),
                'notifications': health(db, mode)}
    if action == 'analytics-forget':
        if set(body) != {'visitor'}:
            raise problem('invalid_analytics')
        visitor = parse_uuid(body['visitor'])
        rate(db, ip, 'analytics-forget-' + mode, 10, 60)
        return db.rpc('analytics_forget', p_environment=mode, p_visitor=visitor)
    visitor = visitor_cookie(headers)
    if not visitor:
        raise problem('analytics_consent_required', 403)
    if re.search(r'bot\b|crawler\b|spider\b|slurp\b|facebookexternalhit\b', headers.get('user-agent', ''), re.I):
        return {'inserted': 0, 'duplicates': 0}
    rate(db, ip, 'analytics-' + mode, 120, 60)
    user = None
    if headers.get('authorization'):
        user = auth_user(db, headers)
    try:
        events = validate_batch(body, origin, mode, visitor, datetime.now(timezone.utc), user['id'] if user else None)
    except (ValueError, TypeError, KeyError):
        # Categories only. Never emit payloads, request URLs, or identifiers.
        print(json.dumps({'analytics': 'invalid_batch', 'environment': mode}), flush=True)
        raise problem('invalid_analytics') from None
    try:
        return db.rpc('analytics_ingest', p_events=events) if events else {'inserted': 0, 'duplicates': 0}
    except problem:
        print(json.dumps({'analytics': 'ingestion_failed', 'environment': mode}), flush=True)
        raise
