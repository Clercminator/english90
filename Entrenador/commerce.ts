import type { AuthClient } from '@supabase/supabase-js';
import './commerce.css';
import cover from './assets/guide-cover.webp';
import trainerPreview from './assets/trainer-desktop.webp';
import mountains from './assets/mountain-journey.webp';
import mountainsMobile from './assets/mountain-journey-mobile.webp';
import { siteConfig } from './config';
import { commercialPath, requiresPremiumAccess } from './commerce-route';
import { analyticsAuth, analyticsPage, checkoutAnalytics, checkoutAttribution, endAnalyticsIdentity, track, trackOnce } from './analytics';
type Config = { enabled: boolean; price: number; environment: string; supabaseUrl: string; supabaseKey: string };
type Purchase = { id: string; status: string; amount_clp: number; created_at: string };
type Account = { email: string; entitled: boolean; orders: Purchase[]; deliveries: { order_id: string; status: string }[] };
type BuyerAuth = InstanceType<typeof AuthClient>;
let auth: BuyerAuth | undefined;
let authSetup: Promise<BuyerAuth> | undefined;
let config: Config | undefined;
let renderId = 0;
let accessUntil = 0;
let paymentTimer: ReturnType<typeof setTimeout> | undefined;
let paymentRequest = 0;
const trackedPurchases = new Set<string>();
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const find = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const support = siteConfig.contactEmail ? `mailto:${siteConfig.contactEmail}` : '/contacto/';
const newTab = 'target="_blank" rel="noopener noreferrer"';
const newTabLabel = '<span class="commerce-visually-hidden"> (abre una pestaña nueva)</span>';
const blockedTabMessage = 'Permite las ventanas emergentes de English90 y vuelve a intentarlo.';

function openPendingTab(title: string, message: string): Window | null {
  // Reserve the tab during the click so it stays available after the request.
  const tab = window.open('', '_blank');
  if (!tab) return null;
  tab.opener = null;
  tab.document.documentElement.lang = 'es';
  tab.document.title = title;
  tab.document.body.textContent = message;
  return tab;
}

function deliveryHelp(identifier?: string): string {
  return `<section class="delivery-help" aria-labelledby="deliveryHelpTitle"><h2 id="deliveryHelpTitle">¿Pagaste y no recibiste tu guía?</h2><p>Si Mercado Pago confirmó tu pago, un problema técnico de entrega no anula tu compra. No vuelvas a pagar.</p><ol><li>Revisa Spam o Promociones y el correo que usaste al comprar.</li><li>Entra a <a href="/cuenta/">Mi cuenta</a> con ese mismo correo y solicita otro enlace de acceso.</li><li>Si no puedes acceder, escribe a <a href="${escape(support)}">${escape(siteConfig.contactEmail || 'soporte')}</a> o <a href="https://wa.me/message/JDI5GLAII5DCG1" target="_blank" rel="noopener noreferrer">WhatsApp para resolver la entrega</a>. Indica el correo de compra, explica brevemente qué ocurrió y comparte el comprobante de Mercado Pago con el identificador de la operación.</li></ol>${identifier?`<p class="order-reference">Referencia del pedido: ${escape(identifier)}</p>`:''}<p>Oculta saldos, datos de tarjeta y movimientos ajenos a esta compra en el comprobante. Nunca envíes contraseñas ni códigos de acceso.</p><p>Revisaremos el pago y, una vez verificado, gestionaremos manualmente la entrega de tu guía sin que tengas que volver a pagar. Sentimos las molestias que pueda causar un fallo técnico.</p></section>`;
}
function event(name: string): void { window.dispatchEvent(new CustomEvent('english90:analytics', { detail: { name } })); }
const labels: Record<string,string> = { pending:'Pendiente', paid:'Pago confirmado', failed:'No se pudo completar', canceled:'Cancelado', refunded:'Reembolsado', disputed:'Pago en disputa', processing:'En preparación', ready:'Guía preparada', queued:'Correo en cola', sent:'Correo enviado', delivered:'Entrega confirmada por el servidor de correo', bounced:'Correo rechazado por el destinatario' };
const messages: Record<string,string> = { sales_disabled:'Las compras todavía no están habilitadas.', sales_not_ready:'Estamos preparando la venta. Vuelve más adelante.', rate_limited:'Has hecho varios intentos. Espera unos minutos antes de volver a intentarlo.', authentication_required:'Ingresa con tu correo para continuar.', purchase_required:'Este recurso requiere una compra vigente de tu cuenta.', guide_processing:'Estamos preparando tu guía. Vuelve a comprobarlo en unos minutos.', forbidden:'Ingresa a tu cuenta para consultar esta compra.', invalid_email:'Revisa tu dirección de correo.', consent_required:'Debes aceptar los términos y la política de privacidad.' };
class ApiError extends Error { constructor(message:string,public code:string){super(message);} }

async function api<T>(action: string, body?: object): Promise<T> {
  const token = auth ? (await auth.getSession()).data.session?.access_token : undefined;
  const response = await fetch(`/api/commerce?action=${action}`, { method: body ? 'POST' : 'GET', cache:'no-store',
    headers: { ...(body ? { 'Content-Type':'application/json' } : {}), ...(token ? { Authorization:`Bearer ${token}` } : {}) },
    ...(body ? { body:JSON.stringify(body) } : {}) });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('El servicio de compra aún no está conectado.');
  const result = await response.json();
  if (!response.ok) throw new ApiError(messages[result.error] || 'No pudimos completar la solicitud. Inténtalo de nuevo o contacta con soporte.',result.error);
  return result as T;
}

async function configure(): Promise<Config> {
  config ??= await api<Config>('config');
  if (!auth && config.supabaseUrl && config.supabaseKey) {
    const { supabaseUrl, supabaseKey } = config;
    const origin = new URL(supabaseUrl);
    authSetup ??= import('@supabase/supabase-js').then(({ AuthClient }) => new AuthClient({
      url: new URL('auth/v1', origin).href,
      // Retain the storage key and implicit email-link flow of the existing Supabase client.
      storageKey: `sb-${origin.hostname.split('.')[0]}-auth-token`,
      persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit',
      headers: { apikey: supabaseKey, Authorization: 'Bearer ' + supabaseKey },
    })).catch(error => { authSetup = undefined; throw error; });
    auth = await authSetup;
  }
  // Wait until the SDK has consumed an activation callback before reading the session.
  if (auth) await auth.getSession();
  analyticsAuth(async () => (await auth?.getSession())?.data.session?.access_token);
  return config;
}

const brand = `<a class="sales-brand" href="/comprar/" aria-label="English90 · Inicio">English<span>90</span><svg viewBox="0 0 150 12" aria-hidden="true"><path d="M3 5 Q52 15 100 5 T147 5"/></svg></a>`;
const whatsapp = `<a class="sales-whatsapp" href="https://wa.me/message/JDI5GLAII5DCG1" target="_blank" rel="noopener noreferrer" aria-label="Resolver dudas por WhatsApp (abre una nueva pestaña)" title="Resolver dudas por WhatsApp"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.52 3.48A11.91 11.91 0 0 0 12.05 0C5.45 0 .08 5.37.07 11.97c0 2.11.55 4.17 1.6 5.99L0 24l6.2-1.63a11.97 11.97 0 0 0 5.84 1.49h.01c6.6 0 11.97-5.37 11.98-11.97a11.9 11.9 0 0 0-3.51-8.41ZM12.05 21.84a9.94 9.94 0 0 1-5.06-1.38l-.36-.22-3.68.97.98-3.59-.24-.37a9.9 9.9 0 0 1-1.52-5.28c0-5.48 4.46-9.94 9.95-9.94a9.87 9.87 0 0 1 7.03 2.92 9.88 9.88 0 0 1 2.91 7.04c0 5.48-4.46 9.94-10.01 9.85Zm5.46-7.45c-.3-.15-1.77-.87-2.04-.97-.28-.1-.48-.15-.68.15-.2.3-.77.97-.95 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.8-1.49-1.78-1.66-2.08-.18-.3-.02-.46.13-.61.13-.14.3-.35.45-.53.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.68-1.63-.93-2.23-.24-.58-.49-.5-.68-.51h-.58c-.2 0-.52.07-.8.37-.27.3-1.05 1.03-1.05 2.51 0 1.48 1.08 2.91 1.23 3.11.15.2 2.12 3.24 5.14 4.54.72.31 1.28.49 1.72.63.72.23 1.37.2 1.89.12.58-.09 1.77-.72 2.02-1.42.25-.7.25-1.3.18-1.42-.08-.13-.28-.2-.58-.35Z"/></svg></a>`;
const footer = `<footer class="sales-footer" data-analytics-section="footer">${brand}<p>Un producto de <strong>IMR Tech SpA</strong></p><div><a href="/terminos/" ${newTab}>Términos y Condiciones${newTabLabel}</a><a href="/privacidad/" ${newTab}>Política de Privacidad${newTabLabel}</a><a href="/entrega-y-reembolsos/" ${newTab}>Entrega y Reembolsos${newTabLabel}</a><a href="${escape(support)}">Soporte</a>${whatsapp}</div></footer>`;
const lineIcon = (name: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${({
  calendar:'<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 3v4m8-4v4M4 11h16M8 15h1m6 0h1m-8 3h1"/>',
  route:'<circle cx="12" cy="12" r="9"/><path d="m16 8-2.5 5.5L8 16l2.5-5.5L16 8Z"/>',
  guide:'<rect x="4" y="4" width="16" height="12" rx="1"/><path d="M2 20h20m-13-4v4m6-4v4"/>',
  mail:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 6 9 7 9-7"/>',
  lock:'<rect x="6" y="10" width="12" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  arrow:'<path d="M4 12h16m-6-6 6 6-6 6"/>',
  external:'<path d="M13 5h6v6m0-6-9 9m9 0v5H5V5h5"/>',
  download:'<path d="M12 3v12m-4-4 4 4 4-4M5 16v5h14v-5"/>',
} as Record<string,string>)[name]}</svg>`;
const icon = (name: string) => `<span class="sales-icon">${lineIcon(name)}</span>`;

export function landingMarkup(): string {
  return `<div class="sales-page sales-landing"><div class="sales-inner">
    <header class="sales-header">${brand}</header>
    <section class="sales-hero" data-analytics-section="hero" aria-labelledby="salesTitle">
      <div class="sales-copy"><h1 id="salesTitle"><span class="sales-lead">Deja de estudiar inglés sin rumbo.</span> <mark>Sigue un plan claro <span class="sales-duration">de 90 días.</span></mark></h1>
        <p>English90 combina una guía paso a paso con una plataforma de práctica y tests online para ayudarte a saber qué estudiar, cómo practicar y cómo avanzar a tu ritmo, sin depender de horarios de clases.</p></div>
      <figure class="sales-product"><div class="product-composition">
        <div class="laptop-mockup"><div class="device-screen"><img src="${trainerPreview}" alt="Captura real del inicio de la plataforma de práctica English90, en su tema oscuro" width="1280" height="800" fetchpriority="high"></div><div class="device-base"></div></div>
        <div class="book-wrap"><img src="${cover}" alt="Portada de la guía English90 Premium" width="595" height="842" fetchpriority="high"></div>
        </div></figure>
      <a class="sales-jump sales-cta" href="#purchase">Quiero mi guía English90 ${lineIcon('arrow')}</a>
    </section>
    <section id="purchase" class="sales-purchase" data-analytics-section="purchase" aria-labelledby="offerTitle">
      <div class="sales-offer"><h2 id="offerTitle">English90 Premium</h2><p class="sales-price">$59.990 <span>CLP</span></p>
        <ul class="sales-inclusions"><li>${lineIcon('check')}<span>Guía digital de English90.</span></li><li>${lineIcon('check')}<span>Plataforma gratuita de práctica y tests.</span></li><li>${lineIcon('check')}<span>Entrega digital por email.</span></li></ul>
        <p class="sales-payment-note">Precio final · Pago único · Sin suscripción</p></div>
      <form id="purchaseForm" class="sales-form"><label class="sales-email-label" for="buyerEmail">Tu correo electrónico</label>
        <div class="sales-email-field">${lineIcon('mail')}<input id="buyerEmail" type="email" name="email" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" placeholder="Tu correo electrónico" maxlength="254" required></div>
        <label class="sales-consent"><input id="buyerConsent" type="checkbox" required><span>Acepto los <a href="/terminos/" ${newTab}>Términos y Condiciones${newTabLabel}</a> y la <a href="/privacidad/" ${newTab}>Política de Privacidad${newTabLabel}</a>.</span></label>
        <button class="sales-cta" type="submit">Quiero English90 por $59.990 ${lineIcon('arrow')}</button>
        <div id="emailConfirmation" class="sales-email-confirmation" role="group" aria-label="Confirma tu correo" hidden><p>Enviaremos tu guía y acceso a:</p><strong id="confirmedEmail"></strong><p>Revisa que esté bien escrito antes de continuar. Mercado Pago se abrirá en una pestaña nueva.</p><button id="confirmEmail" class="sales-cta" type="button">Confirmar correo e ir a Mercado Pago ${lineIcon('external')}</button><button id="correctEmail" class="sales-correct-email" type="button">Corregir correo</button></div>
        <p class="sales-email-help">La contraseña del PDF estará en tu cuenta. Recibirás por email el enlace de acceso.</p>
        <p class="sales-recovery-note">¿Ya pagaste y no recibiste la guía? <a href="/entrega-y-reembolsos/#ayuda-entrega" ${newTab}>Consulta los pasos para recuperar tu compra.${newTabLabel}</a></p>
        <p class="sales-secure">${lineIcon('lock')} Pago a través de Mercado Pago Checkout Pro</p><p id="checkoutMessage" role="status" aria-live="polite"></p>
      </form>
    </section>
    <ul class="sales-benefits" data-analytics-section="benefits"><li>${icon('calendar')}<p><strong>Estudia a tu ritmo,</strong><br>sin horarios ni clases obligatorias.</p></li><li>${icon('route')}<p><strong>Sigue una ruta paso a paso</strong><br>en lugar de preguntarte qué estudiar.</p></li><li>${icon('guide')}<p><strong>Practica y mide tu avance</strong><br>complementa tu guía con la plataforma de práctica y tests online.</p></li></ul>
    </div><div class="sales-journey" aria-hidden="true"><img src="${mountainsMobile}" srcset="${mountainsMobile} 800w, ${mountains} 1600w" sizes="100vw" alt="" width="1600" height="533" loading="lazy" decoding="async"></div>${footer}
  </div>`;
}

function cryptoToken(): string { return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+','-').replaceAll('/','_').replaceAll('=',''); }
function bindLanding(): void {
  analyticsPage('landing');
  event('landing_view');
  find<HTMLAnchorElement>('purchase')?.querySelector('a')?.addEventListener('click', () => event('cta_click'));
  document.querySelector('.sales-jump')?.addEventListener('click', ev => {
    ev.preventDefault();
    event('cta_click');
    trackOnce('section_engaged', { section: 'hero' }, 'engaged/hero');
    track('cta_clicked', { placement: 'hero' });
    const email = find('buyerEmail');
    email.focus({preventScroll:true});
    email.scrollIntoView({ behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center' });
  });
  const form = find<HTMLFormElement>('purchaseForm');
  const checkoutButton = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
  checkoutButton.addEventListener('click', () => {
    trackOnce('section_engaged', { section: 'purchase' }, 'engaged/purchase');
    track('cta_clicked', { placement: 'purchase' });
  });
  form.addEventListener('input', () => track('purchase_form_started'), { once: true });
  form.addEventListener('invalid', ev => {
    if ((ev.target as HTMLElement).id === 'buyerEmail') track('purchase_form_field_error', { field: 'email' });
    if ((ev.target as HTMLElement).id === 'buyerConsent') track('purchase_form_field_error', { field: 'terms' });
  }, true);
  document.querySelector('.sales-whatsapp')?.addEventListener('click', () => track('contact_clicked', { placement: 'whatsapp' }));
  let confirmedEmail = '';
  const resetConfirmation = () => { confirmedEmail=''; find('emailConfirmation').hidden=true; checkoutButton.hidden=false; };
  find('buyerEmail').addEventListener('input',resetConfirmation);
  find('correctEmail').onclick=()=>{resetConfirmation();find('buyerEmail').focus();};
  find('confirmEmail').onclick=()=>{confirmedEmail=find<HTMLInputElement>('buyerEmail').value.trim().toLowerCase();form.requestSubmit();};
  form.onsubmit = async ev => {
    ev.preventDefault();
    if (checkoutButton.disabled || !form.reportValidity()) return;
    const buyer = find<HTMLInputElement>('buyerEmail').value.trim().toLowerCase();
    if (confirmedEmail !== buyer) {
      find('confirmedEmail').textContent=buyer;
      find('emailConfirmation').hidden=false;
      checkoutButton.hidden=true;
      find('confirmEmail').focus();
      return;
    }
    const message = find('checkoutMessage');
    track('purchase_form_submitted');
    const tab = openPendingTab('English90 · Mercado Pago', 'Preparando tu pago…');
    if (!tab) {
      track('checkout_creation_failed', { reason: 'popup_blocked' });
      message.textContent = blockedTabMessage;
      return;
    }
    find('emailConfirmation').hidden=true;
    checkoutButton.hidden=false;
    checkoutButton.disabled = true;
    message.textContent = 'Preparando tu pago…'; event('cta_click');
    try {
      const settings = await configure();
      if (!settings.enabled) throw new Error('Las compras todavía no están habilitadas. Puedes seguir usando la práctica gratuita.');
      let attempt: {key:string;token:string;email:string};
      try { attempt=JSON.parse(sessionStorage.getItem('english90-checkout') || 'null'); } catch { attempt=null!; }
      if (!attempt || attempt.email!==buyer) { attempt={key:crypto.randomUUID(),token:cryptoToken(),email:buyer}; sessionStorage.setItem('english90-checkout',JSON.stringify(attempt)); }
      track('checkout_creation_started');
      const result=await api<{url:string;order:string}>('checkout',{email:buyer,consent:find<HTMLInputElement>('buyerConsent').checked,key:attempt.key,token:attempt.token,attribution:checkoutAttribution(), ...checkoutAnalytics()});
      const url=new URL(result.url);
      if (url.protocol!=='https:' || url.hostname!=='www.mercadopago.cl') throw new Error('No pudimos validar el destino de pago.');
      const order = JSON.stringify({order:result.order,token:attempt.token});
      sessionStorage.setItem('english90-order', order);
      if (tab.closed) throw new Error('La pestaña de Mercado Pago se cerró. Vuelve a intentarlo.');
      // Mercado Pago redirects this tab back to /pago, which reads its own session storage.
      tab.sessionStorage.setItem('english90-order', order);
      tab.location.replace(url.href);
      event('checkout_started');
      track('checkout_redirected');
      message.textContent = 'Continúa tu pago en la pestaña de Mercado Pago.';
    } catch (error) {
      track('checkout_creation_failed', { reason: error instanceof ApiError && /^[a-z0-9_]{1,40}$/.test(error.code) ? error.code : 'checkout_unavailable' });
      tab.close();
      if(error instanceof ApiError && error.code==='checkout_already_completed') { sessionStorage.removeItem('english90-checkout'); message.textContent='Este intento ya terminó. Consulta tu cuenta si pagaste; para iniciar otra compra, vuelve a pulsar el botón.'; }
      else message.textContent=error instanceof Error?error.message:'No pudimos iniciar la compra.';
    } finally {
      checkoutButton.disabled=false;
    }
  };
  void configure().then(c => { if (c.environment==='sandbox') find('checkoutMessage').textContent=c.enabled?'PRUEBA SANDBOX: sin cobro real. Entrega un PDF técnico de prueba; solo admite el correo autorizado.':'Entorno de pruebas. El checkout aún no está habilitado.'; else if (!c.enabled) find('checkoutMessage').textContent='Venta en preparación. El cobro aún no está habilitado.'; }).catch(() => { find('checkoutMessage').textContent='Venta en preparación. El servicio de compra aún no está conectado.'; });
}

function shell(content: string): string { return `<div class="sales-page sales-account"><header class="sales-header">${brand}<a href="/cuenta/">Mi cuenta</a></header><section class="account-panel">${content}</section>${footer}</div>`; }

function purchaseMarkup(order: Purchase, data: Account, index: number): string {
  const paid = order.status === 'paid';
  const amount = order.amount_clp === 0 ? 'Sin costo' : '$' + order.amount_clp.toLocaleString('es-CL') + ' CLP';
  const delivery = data.deliveries.find(d => d.order_id === order.id)?.status || 'pending';
  return `<article class="account-order${paid ? ' account-order-guide' : ''}">
    ${paid ? `<div class="account-cover"><img src="${cover}" alt="Portada de la guía English90 Premium" width="595" height="842"></div>` : ''}
    <div class="account-order-content">
      <p class="account-order-status">${escape(labels[order.status] || order.status)}</p>
      <h2>${paid ? 'Tu guía English90 Premium' : 'English90 Premium'}</h2>
      <p class="account-order-meta">${amount} · Entrega: ${escape(labels[delivery] || delivery)}</p>
      ${paid ? `<p class="account-guide-instructions">Abre el PDF en otra pestaña y usa la contraseña de este pedido para desbloquearlo.</p>
        <div class="account-order-actions">
          <button class="sales-cta" data-download="${escape(order.id)}">${lineIcon('download')} Descargar guía (PDF)</button>
          <button class="account-secondary" data-password="${escape(order.id)}" aria-expanded="false" aria-controls="pdfSecret-${index}">${lineIcon('lock')} <span>Ver contraseña del PDF</span></button>
        </div>
        <div id="pdfSecret-${index}" class="account-secret" hidden><p>Contraseña del PDF</p><code></code></div>
        <p class="account-order-message" role="status"></p>` : ''}
      <p class="order-reference">Pedido ${escape(order.id)}</p>
    </div>
  </article>`;
}

async function account(view: HTMLElement, id: number): Promise<void> {
  view.innerHTML=shell('<h1>Tu cuenta English90</h1><p role="status">Consultando tu cuenta…</p>');
  try {
    await configure(); if (id!==renderId) return;
    const session=auth?(await auth.getSession()).data.session:null;
    if (!session) {
      view.innerHTML=shell(`<p class="sales-kicker">TU GUÍA, SIEMPRE A MANO</p><h1>Ingresa con tu correo</h1><p>Usa el mismo correo de tu compra. Te enviaremos un enlace de acceso; no necesitas recordar una contraseña de cuenta.</p><form id="loginForm" class="sales-form"><label for="loginEmail">Correo electrónico</label><input id="loginEmail" type="email" autocomplete="email" required maxlength="254"><button class="sales-cta">Enviar enlace de acceso</button><p id="loginMessage" role="status"></p></form>${deliveryHelp()}`);
      find<HTMLFormElement>('loginForm').onsubmit=async ev => { ev.preventDefault(); const button=find('loginForm').querySelector('button')!; button.disabled=true;
        track('account_access_requested');
        try { await api('login',{email:find<HTMLInputElement>('loginEmail').value}); find('loginMessage').textContent='Revisa tu correo. Si el mensaje no aparece, revisa spam o vuelve a solicitar el enlace más tarde.'; }
        catch (error) { track('account_access_failed'); find('loginMessage').textContent=(error as Error).message; } finally { button.disabled=false; }
      }; return;
    }
    if (new URLSearchParams(location.search).get('view') === 'analytics') {
      const { renderReport } = await import('./analytics-report');
      if (id === renderId) await renderReport(view, shell, body => api('analytics-report', body),
        () => api('admin-notification-test', {}));
      return;
    }
    const data=await api<Account>('account',{}); if (id!==renderId) return;
    track('account_authenticated');
    view.innerHTML=shell(`<div class="account-heading"><div><h1>Tu cuenta English90</h1><p class="account-email">${escape(data.email)}</p></div><button id="logout" class="account-text-button">Cerrar sesión</button></div>
      ${data.entitled ? '' : '<p>No hay una compra vigente vinculada a esta cuenta. Si acabas de pagar, espera unos minutos y actualiza.</p>'}
      ${data.orders.length ? `<div class="account-purchases">${data.orders.map((order, index) => purchaseMarkup(order, data, index)).join('')}</div>` : ''}
      <div class="account-actions">${data.entitled ? `<a class="account-secondary" href="/#/guide" ${newTab}>Ir a mi práctica ${lineIcon('external')}${newTabLabel}</a>` : ''}<button id="refreshAccount" class="account-text-button">Actualizar estado</button></div>
      <details class="account-help"><summary>Ayuda con tu pedido</summary>${deliveryHelp()}</details>`);
    find('refreshAccount').onclick=()=>void account(view,id);
    find('logout').onclick=async()=>{ accessUntil=0; await auth?.signOut(); endAnalyticsIdentity(); void account(view,id); };
    view.querySelectorAll<HTMLElement>('.account-order-guide').forEach(card => {
      const download = card.querySelector<HTMLButtonElement>('[data-download]')!;
      const password = card.querySelector<HTMLButtonElement>('[data-password]')!;
      const message = card.querySelector<HTMLElement>('.account-order-message')!;
      const secret = card.querySelector<HTMLElement>('.account-secret')!;
      const value = secret.querySelector('code')!;
      const passwordLabel = password.querySelector('span')!;
      download.onclick = async () => {
        track('guide_download_requested');
        const tab = openPendingTab('English90 · Guía PDF', 'Preparando tu guía…');
        if (!tab) { message.textContent = blockedTabMessage; return; }
        download.disabled = true;
        message.textContent = 'Preparando tu guía…';
        try {
          const result = await api<{url:string}>('download', {order:download.dataset.download});
          if (!card.isConnected) { tab.close(); return; }
          if (tab.closed) throw new Error('La pestaña del PDF se cerró. Vuelve a intentarlo.');
          const url = new URL(result.url);
          if (url.origin !== new URL(config!.supabaseUrl).origin || url.protocol !== 'https:') throw new Error('No pudimos validar el enlace de descarga.');
          tab.location.replace(url.href);
          message.textContent = 'La guía se abrió en otra pestaña.';
        } catch (error) {
          track('guide_access_failed');
          tab.close();
          message.textContent = (error as Error).message;
        } finally { download.disabled = false; }
      };
      password.onclick = async () => {
        message.textContent = '';
        if (!secret.hidden) {
          value.textContent = '';
          secret.hidden = true;
          password.setAttribute('aria-expanded', 'false');
          passwordLabel.textContent = 'Ver contraseña del PDF';
          return;
        }
        password.disabled = true;
        try {
          const result = await api<{password:string}>('password', {order:password.dataset.password});
          value.textContent = result.password;
          secret.hidden = false;
          password.setAttribute('aria-expanded', 'true');
          passwordLabel.textContent = 'Ocultar contraseña';
        } catch (error) { message.textContent = (error as Error).message; }
        finally { password.disabled = false; }
      };
    });
  } catch(error) { if(id===renderId) view.innerHTML=shell(`<h1>No pudimos consultar tu cuenta</h1><p role="alert">${escape((error as Error).message)}</p><a href="/cuenta/">Volver a intentar</a>${deliveryHelp()}`); }
}

async function payment(view: HTMLElement, id: number, checks = 0): Promise<void> {
  clearTimeout(paymentTimer);
  const request = ++paymentRequest;
  if (!checks) view.innerHTML=shell('<h1>Consultemos el estado de tu pago</h1><p role="status">Comprobando el registro de tu compra…</p>');
  try {
    let saved: {order:string;token:string}|null=null;
    try { saved=JSON.parse(sessionStorage.getItem('english90-order')||'null'); } catch { /* Account login recovers access on another device. */ }
    const identifier=new URLSearchParams(location.search).get('order') || saved?.order;
    if (!identifier || !saved || saved.order!==identifier) {
      view.innerHTML=shell(`<h1>Consulta tu compra desde tu cuenta</h1><p>Para proteger tus datos, ingresa con el correo usado al comprar.</p><a class="sales-cta" href="/cuenta/">Ingresar a mi cuenta →</a>${deliveryHelp()}`); return;
    }
    const result=await api<{status:string;delivery:string}>('status',{order:identifier,token:saved.token}); if(id!==renderId || request!==paymentRequest) return;
    const paid=result.status==='paid';
    if(paid && !trackedPurchases.has(identifier)) { trackedPurchases.add(identifier); event('verified_purchase'); }
    const headline=paid?'¡Gracias por elegir English90!':result.status==='pending'?'Tu pago sigue en proceso.':labels[result.status]||'Estado de tu compra';
    const failedDelivery=['failed','bounced'].includes(result.delivery);
    const sent=['sent','delivered'].includes(result.delivery);
    const detail=paid?'Tu pago está confirmado. Ya diste el primer paso en tu camino para aprender inglés.':result.status==='pending'?'Todavía no recibimos una confirmación del pago. No vuelvas a pagar mientras comprobamos tu pedido.':'No se ha habilitado la guía para este pedido. Puedes consultar los detalles con soporte.';
    const delivery=paid?`<p class="payment-guide">${failedDelivery?'Tu compra está registrada, pero hubo un problema al preparar o enviar la guía. No necesitas volver a pagar. Ingresa a tu cuenta para comprobar si tu descarga está disponible y contacta con soporte si necesitas ayuda.':sent?'Hemos enviado un correo con el enlace a tu guía protegida y el acceso a tu cuenta. Revisa también Spam o Promociones.':'Estamos preparando tu guía protegida. Recibirás por email el enlace de descarga y el acceso a tu cuenta.'}</p><p>Entrega: ${escape(labels[result.delivery]||'En preparación')}. La contraseña del PDF está en tu cuenta. Si el enlace de acceso vence, puedes solicitar uno nuevo allí.</p>`:'';
    const waiting=result.status==='pending' || (paid && ['pending','processing','ready','queued'].includes(result.delivery));
    const automatic=waiting && checks<12;
    const state=result.status+'/'+result.delivery+'/'+automatic;
    if(view.dataset.paymentState!==state || !checks) {
      const restoreFocus=document.activeElement?.id==='checkPayment';
      view.innerHTML=shell(`${paid?`<div class="payment-welcome" aria-hidden="true">${lineIcon('check')}</div>`:''}<h1>${escape(headline)}</h1><p>${escape(detail)}</p>${delivery}<div class="account-actions"><a class="sales-cta" href="/cuenta/" ${paid ? newTab : ''}>${paid ? 'Acceder a mi guía y contraseña' + lineIcon('external') + newTabLabel : 'Ir a mi cuenta'}</a><button id="checkPayment" class="account-secondary">Comprobar de nuevo</button></div><p><a href="${escape(support)}">Contactar con soporte</a></p><p id="returnMessage" role="status" aria-live="polite">${automatic?'Actualizamos el estado automáticamente durante un minuto.':waiting?'Puedes comprobar de nuevo o recuperar el acceso desde tu cuenta.':''}</p>${deliveryHelp(identifier)}`);
      view.dataset.paymentState=state;
      find('checkPayment').onclick=()=>void payment(view,id);
      if(restoreFocus)find('checkPayment').focus({preventScroll:true});
    }
    if(automatic) paymentTimer=setTimeout(()=>{if(id===renderId)void payment(view,id,checks+1);},5000);
  } catch(error) { if(id===renderId && request===paymentRequest) view.innerHTML=shell(`<h1>Estamos comprobando tu compra</h1><p>${escape((error as Error).message)}</p><p>No vuelvas a pagar si ya completaste el pago. Puedes recuperar el acceso desde tu cuenta o contactar con soporte.</p><a href="/pago/">Comprobar de nuevo</a> · <a href="/cuenta/">Ir a mi cuenta</a> · <a href="${escape(support)}">Soporte</a>${deliveryHelp()}`); }
}

export function renderCommercial(view: HTMLElement, force?: string): boolean {
  clearTimeout(paymentTimer);
  const path=force || commercialPath();
  const guard=Date.now()>accessUntil && requiresPremiumAccess();
  document.body.classList.toggle('commercial',!!path || guard);
  document.body.classList.toggle('sales-landing-view',path==='landing');
  const id=++renderId;
  if(!path && !guard) return false;
  if(path!=='landing') void import('./account.css');
  document.title='English90 · '+(path==='landing'?'Tu plan de inglés de 90 días':path==='payment'?'Estado de tu pago':'Mi cuenta');
  if(path==='landing') { view.innerHTML=landingMarkup(); bindLanding(); }
  else if(path==='payment') { analyticsPage('payment'); void payment(view,id); }
  else if(guard) {
    view.innerHTML=shell('<h1>Verificando tu acceso…</h1>');
    void configure().then(async()=>{const data=await api<Account>('account',{}); if(id!==renderId)return; if(data.entitled){ accessUntil=Date.now()+60000; document.body.classList.remove('commercial'); window.dispatchEvent(new CustomEvent('english90:access',{detail:{allowed:true}})); } else void account(view,id); }).catch(()=>void account(view,id));
  } else {
    if (new URLSearchParams(location.search).get('view') !== 'analytics') analyticsPage('account');
    void account(view,id);
  }
  return true;
}
