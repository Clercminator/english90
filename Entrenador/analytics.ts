import catalog from '../server/analytics_events.json';
import './analytics.css';
import { promotionOrigins, readCampaign, withCampaign, type Campaign } from './promotion';

type EventName = keyof typeof catalog;
type NumericProperty = 'percent' | 'seconds' | 'day' | 'score' | 'milliseconds';
type Properties<N extends EventName> = Partial<{
  [K in keyof (typeof catalog)[N]]: K extends 'visible' | 'correct' | 'retry' ? boolean : K extends NumericProperty ? number : string;
}>;
type Touches = { first: Campaign; last: Campaign };
type Source = 'landing' | 'platform';
type Event = { id: string; name: EventName; at: string; session: string; page: string; source: Source;
  route: string; properties: Record<string, unknown>; attribution?: Touches };

const actionUrl = '/api/commerce?action=';
const campaignKey = 'english90-campaign-v1';
const consentedCampaignKey = 'english90-consented-campaign-v1';
const preferenceKey = 'e90_analytics_preference';
const visitorKey = 'e90_analytics_visitor';
const sessionKey = 'e90_analytics_session';
const sessionMs = 30 * 60 * 1000;
const retentionSeconds = 90 * 86400;
const productionHosts = Object.values(promotionOrigins).map(origin => new URL(origin).hostname);
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const queue: Event[] = [];
let queuedVisitor: string | undefined;
let oncePerPage = new Set<string>();
let runtime: Promise<boolean> | undefined;
let enabled = false;
let initialized = false;
let source: Source = 'platform';
let route = 'home';
let page = '';
let pageSession = '';
let announcedSession = '';
let lastInteraction = 0;
let lastScroll = 0;
let activeSince = 0;
let activeSection = '';
let failures = 0;
let timer = 0;
let sending = false;
let credentials: (() => Promise<string | undefined>) | undefined;
let observer: IntersectionObserver | undefined;
let sectionTimers: number[] = [];
let sections = new Set<string>();
let currentSections = new Map<string, number>();
let milestones = new Set<number>();
let analyticsKey = '';
let preferencesPending = false;
let handoffStarted = false;

const cookie = (key: string) => document.cookie.split('; ').find(part => part.startsWith(key + '='))?.slice(key.length + 1);
function setCookie(key: string, value: string, age: number): void {
  const domain = productionHosts.includes(location.hostname) ? '; Domain=imrtech.xyz' : '';
  document.cookie = `${key}=${value}; Path=/; SameSite=Strict; Max-Age=${age}${domain}${location.protocol === 'https:' ? '; Secure' : ''}`;
}
const allowed = () => enabled && cookie(preferenceKey) === 'yes' && navigator.globalPrivacyControl !== true;

declare global { interface Navigator { globalPrivacyControl?: boolean } }

let acquisitionCache: Touches | undefined;
let campaignRead = false;
function rememberCampaign(): Touches | undefined {
  if (campaignRead) return acquisitionCache;
  campaignRead = true;
  const current = readCampaign(new URLSearchParams(location.search));
  try {
    const stored = sessionStorage.getItem(campaignKey);
    if (stored) acquisitionCache = JSON.parse(stored) as Touches;
  } catch { /* Storage may be unavailable. */ }
  if (Object.keys(current).length) {
    acquisitionCache = { first: acquisitionCache?.first ?? current, last: current };
    try { sessionStorage.setItem(campaignKey, JSON.stringify(acquisitionCache)); } catch { /* Use current-page attribution. */ }
  }
  return acquisitionCache;
}

export function checkoutAttribution(): Campaign {
  return touchSnapshot()?.last ?? {};
}

function preserveCampaignOnLinks(): void {
  if (handoffStarted || !Object.values(promotionOrigins).includes(location.origin)) return;
  handoffStarted = true;
  // A tagged promotion can follow an intentional navigation between the two public sites.
  for (const eventName of ['click', 'auxclick', 'contextmenu']) {
    document.addEventListener(eventName, event => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link?.href || link.hasAttribute('download')) return;
      const target = new URL(link.href);
      if (target.origin === location.origin || !Object.values(promotionOrigins).includes(target.origin)) return;
      if (target.pathname !== '/' && !(target.origin === promotionOrigins.landing && /^\/comprar\/?$/.test(target.pathname))) return;
      if (Object.keys(readCampaign(target.searchParams)).length) return;
      const tags = rememberCampaign()?.last;
      if (tags) link.href = withCampaign(target, tags).href;
    }, { capture: true });
  }
}

function touchSnapshot(): Touches | undefined {
  const current = rememberCampaign();
  const visitor = cookie(visitorKey);
  if (!allowed() || !visitor) return current;
  try {
    const saved = JSON.parse(localStorage.getItem(consentedCampaignKey) ?? 'null') as (Touches & { visitor: string; expires: number }) | null;
    const previous = saved?.visitor === visitor && saved.expires > Date.now() ? saved : undefined;
    if (!current) return previous;
    const touches = { first: previous?.first ?? current.first, last: current.last };
    localStorage.setItem(consentedCampaignKey, JSON.stringify({ ...touches, visitor, expires: Date.now() + retentionSeconds * 1000 }));
    return touches;
  } catch { return current; }
}

export function checkoutAnalytics(): { analytics_session?: string } {
  const session = allowed() ? readSession(false) : undefined;
  return session ? { analytics_session: session } : {};
}

function readSession(refresh: boolean): string | undefined {
  if (!allowed()) return;
  const previous = cookie(sessionKey)?.split('.');
  const now = Date.now();
  const current = previous && uuidPattern.test(previous[0]) && now - Number(previous[1]) < sessionMs ? previous[0] : crypto.randomUUID();
  if (refresh || current !== previous?.[0]) setCookie(sessionKey, `${current}.${now}`, sessionMs / 1000);
  if (!uuidPattern.test(cookie(visitorKey) ?? '')) setCookie(visitorKey, crypto.randomUUID(), retentionSeconds);
  return uuidPattern.test(cookie(visitorKey) ?? '') ? current : undefined;
}

function enqueue<N extends EventName>(name: N, properties: Properties<N>, session: string): void {
  if (queue.length >= 120) queue.shift();
  const touches = name === 'page_viewed' ? touchSnapshot() : undefined;
  queue.push({ id: crypto.randomUUID(), name, at: new Date().toISOString(), session, page, source, route,
    properties, ...(touches ? { attribution: touches } : {}) });
  schedule(1500);
}

export function track<N extends EventName>(name: N, properties: Properties<N> = {}): void {
  if (!allowed() || !page) return;
  const session = readSession(true);
  if (!session) return;
  const visitor = cookie(visitorKey);
  if (queuedVisitor !== visitor) {
    // Another tab may have signed out or withdrawn consent since this page loaded.
    queue.length = 0;
    queuedVisitor = visitor;
    pageSession = '';
    announcedSession = '';
    oncePerPage = new Set();
  }
  if (pageSession !== session) {
    pageSession = session;
    page = crypto.randomUUID();
    if (announcedSession !== session) {
      announcedSession = session;
      enqueue('session_started', {}, session);
    }
    enqueue('page_viewed', { device: innerWidth < 640 ? 'mobile' : innerWidth < 1024 ? 'tablet' : 'desktop' }, session);
    if (['daily', 'cards', 'challenge', 'routes', 'assessments', 'guide', 'situations', 'ai'].includes(route)) {
      enqueue('tool_opened', { tool: route }, session);
    }
    if (name === 'page_viewed') return;
  }
  enqueue(name, properties, session);
}

export function trackOnce<N extends EventName>(name: N, properties: Properties<N>, key: string): void {
  if (!allowed() || oncePerPage.has(key)) return;
  oncePerPage.add(key);
  track(name, properties);
}

function schedule(delay: number): void {
  if (!timer) timer = window.setTimeout(() => { timer = 0; void flush(); }, delay);
}

async function flush(keepalive = false): Promise<void> {
  if (sending || !allowed() || !queue.length) return;
  const visitor = cookie(visitorKey);
  if (!visitor || visitor !== queuedVisitor) {
    queue.length = 0;
    return;
  }
  const batch = queue.splice(0, 20);
  sending = true;
  try {
    // Authentication is needed only for the account association event.
    const token = batch.some(event => event.name === 'account_authenticated') ? await credentials?.() : undefined;
    if (!allowed() || visitor !== cookie(visitorKey)) return;
    const response = await fetch(actionUrl + 'analytics-events', {
      method: 'POST', keepalive, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify({ version: 1, events: batch }),
    });
    if (!response.ok && (response.status >= 500 || response.status === 429)) throw new Error();
    failures = 0;
  } catch {
    failures++;
    if (failures <= 3 && allowed() && visitor === cookie(visitorKey)) queue.unshift(...batch.slice(0, 120 - queue.length));
    if (failures > 3) failures = 0;
  } finally {
    sending = false;
    if (queue.length && allowed()) schedule(failures ? 2000 * 2 ** failures : 1500);
  }
}

export function analyticsAuth(provider: () => Promise<string | undefined>): void { credentials = provider; }

export function endAnalyticsIdentity(): void {
  queue.length = 0;
  queuedVisitor = undefined;
  setCookie(visitorKey, '', 0);
  setCookie(sessionKey, '', 0);
  pageSession = '';
  announcedSession = '';
  try { localStorage.removeItem(consentedCampaignKey); } catch { /* Browser storage may be disabled. */ }
}

function renderPreferences(): void {
  const configured = cookie(preferenceKey);
  const settings = location.pathname.replace(/\/$/, '') === '/cookies';
  let mount = document.getElementById('analytics-preferences');
  if (!mount && enabled && (settings || !configured) && navigator.globalPrivacyControl !== true) {
    mount = document.createElement('section');
    mount.id = 'analytics-preferences';
    mount.className = settings ? 'analytics-preferences' : 'analytics-preferences analytics-notice';
    mount.setAttribute('aria-label', 'Preferencias de medición');
    mount.innerHTML = `<p>Medición opcional de uso para mejorar English90. <a href="/cookies/">Preferencias y detalles</a></p>
      <div><button type="button" data-analytics-preference="no">Rechazar</button>
      <button type="button" data-analytics-preference="yes">Aceptar</button></div>
      ${settings ? '<p role="status" data-preference-state></p>' : ''}`;
    (settings ? document.querySelector('main') ?? document.body : document.body).append(mount);
  }
  if (!mount) return;
  mount.hidden = !enabled || (!settings && !!configured) || navigator.globalPrivacyControl === true;
  const current = mount.querySelector<HTMLElement>('[data-preference-state]');
  if (current) current.textContent = configured === 'yes' ? 'Activadas' : configured === 'no' ? 'Desactivadas' : 'Sin elegir';
}

function recordTime(): void {
  if (!allowed() || !activeSince) return;
  const end = Math.min(Date.now(), lastInteraction + 60_000);
  const seconds = Math.floor((end - activeSince) / 1000);
  if (seconds >= 2) track('active_time_recorded', { seconds: Math.min(seconds, 60), ...(activeSection ? { section: activeSection } : {}) });
  activeSince = document.hidden || end < Date.now() - 1000 ? 0 : end;
}

function start(): void {
  if (initialized) return;
  initialized = true;
  for (const type of ['pointerdown', 'keydown', 'scroll'] as const) window.addEventListener(type, () => {
    const now = Date.now();
    if (type === 'scroll' && now - lastScroll < 150) return;
    if (type === 'scroll') lastScroll = now;
    if (now - lastInteraction > 60_000) activeSince = now;
    lastInteraction = now;
    if (route !== 'landing' || type !== 'scroll' || !allowed()) return;
    const height = document.documentElement.scrollHeight - innerHeight;
    if (height <= 0) return;
    for (const percent of [25, 50, 75, 90, 100]) {
      if (!milestones.has(percent) && (scrollY + 1) * 100 >= height * percent) {
        milestones.add(percent);
        track('scroll_depth_reached', { percent });
      }
    }
  }, { passive: true });
  window.setInterval(recordTime, 30_000);
  document.addEventListener('visibilitychange', () => {
    recordTime();
    if (document.hidden) {
      if (cookie(sessionKey)) track('page_visibility_changed', { visible: false });
      void flush(true);
    }
    else if (Date.now() < lastInteraction + 60_000) { activeSince = Date.now(); track('page_visibility_changed', { visible: true }); }
  });
  window.addEventListener('pagehide', () => { recordTime(); void flush(true); });
  window.addEventListener('error', event => {
    if (event instanceof ErrorEvent && !sections.has('script-error')) {
      sections.add('script-error');
      track('client_error', { reason: 'script_error' });
    }
  });
  document.addEventListener('click', event => {
    const button = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-analytics-preference]');
    if (!button || !enabled || preferencesPending) return;
    const accept = button.dataset.analyticsPreference === 'yes';
    const forget = !accept && allowed() ? cookie(visitorKey) : undefined;
    // Start removal with the current capability, then disable capture immediately.
    if (forget) {
      preferencesPending = true;
      void fetch(actionUrl + 'analytics-forget', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visitor: forget }) })
        .then(response => { if (!response.ok) throw new Error(); })
        .catch(() => { const state = document.querySelector('[data-preference-state]'); if (state) state.textContent = 'Medición desactivada. Solicita la eliminación de registros anteriores en Contacto.'; })
        .finally(() => { preferencesPending = false; });
    }
    if (!accept) endAnalyticsIdentity();
    setCookie(preferenceKey, accept ? 'yes' : 'no', retentionSeconds);
    renderPreferences();
    if (accept && allowed() && !pageSession) { remountSections(); track('page_viewed'); }
  });
}

function remountSections(): void {
  observer?.disconnect();
  sectionTimers.forEach(clearTimeout);
  sectionTimers = [];
  currentSections = new Map();
  if (!allowed() || route !== 'landing' || !('IntersectionObserver' in window)) return;
  observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const name = (entry.target as HTMLElement).dataset.analyticsSection!;
      if (!entry.isIntersecting) { currentSections.delete(name); continue; }
      const entered = performance.now();
      currentSections.set(name, entered);
      sectionTimers.push(window.setTimeout(() => {
        if (!allowed() || currentSections.get(name) !== entered || sections.has(name)) return;
        sections.add(name);
        activeSection = name;
        track('section_viewed', { section: name });
        if (name === 'purchase') track('purchase_form_viewed');
      }, 700));
      sectionTimers.push(window.setTimeout(() => {
        if (allowed() && currentSections.get(name) === entered && Date.now() - lastInteraction < 30_000) {
          trackOnce('section_engaged', { section: name }, 'engaged/' + name);
        }
      }, 3000));
    }
  }, { threshold: 0.25 });
  document.querySelectorAll('[data-analytics-section]').forEach(element => observer!.observe(element));
}

export function analyticsPage(nextRoute: string, routeKey = nextRoute): void {
  // Payment recovery has no analytics notice or extra setup unless the visitor opted in.
  if (nextRoute === 'payment' && cookie(preferenceKey) !== 'yes') return;
  const nextSource: Source = location.hostname === productionHosts[0] || (!productionHosts.includes(location.hostname) && nextRoute === 'landing')
    ? 'landing' : 'platform';
  rememberCampaign();
  preserveCampaignOnLinks();
  if (!page || source !== nextSource || analyticsKey !== routeKey) {
    const changed = !!page;
    recordTime();
    source = nextSource;
    route = nextRoute;
    analyticsKey = routeKey;
    page = crypto.randomUUID();
    pageSession = '';
    oncePerPage = new Set();
    sections = new Set();
    milestones = new Set();
    activeSection = '';
    if (changed) track('route_changed');
  }
  runtime ??= fetch(actionUrl + 'config', { cache: 'no-store' })
    .then(async response => (response.ok ? await response.json() : {}) as { analyticsEnabled?: boolean })
    .then(settings => settings.analyticsEnabled === true)
    .catch(() => false);
  void runtime.then(active => {
    enabled = active;
    if (!active) return;
    start();
    renderPreferences();
    if (allowed() && !pageSession) {
      track('page_viewed');
      const nav = performance.getEntriesByType('navigation')[0];
      if (nav && nav.duration > 0) track('performance_recorded', { metric: 'navigation_load', milliseconds: Math.min(120_000, Math.round(nav.duration)) });
    }
    remountSections();
  });
}
