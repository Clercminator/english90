import { campaignKeys, promotionOrigins, readCampaign, withCampaign } from './promotion';

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;
type Report = {
  commerce_linking_enabled?: boolean;
  notifications?: {
    enabled: boolean; unavailable?: boolean; recipients?: string[]; pending?: number; failed?: number;
    last_sent?: string | null; provider_status?: string | null;
  };
  environment: string; since: string; until: string; overview: Row; commerce: Row; funnel: Row; health: Row;
  events: Row[]; acquisition: Row[]; order_campaigns: Row[]; promotions?: Row[]; retention: Row[]; study_time: Row;
  abandonment: Row; last_landing_section: Row[]; previous: Row | null;
  journey: (Row & { properties: Record<string, Cell> })[]; journey_orders: Row[];
};

const number = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('es-CL', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santiago' });
const percentage = new Intl.NumberFormat('es-CL', { style: 'percent', maximumFractionDigits: 1 });
const html = (value: unknown): string => String(value ?? '—').replace(/[&<>"']/g, token => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[token]!);
const display = (value: Cell) => value === null || value === undefined ? '—' : typeof value === 'number' ? number.format(value) : html(value);
const ratio = (part: Cell, total: Cell) => typeof total === 'number' && total > 0 && typeof part === 'number' ? percentage.format(part / total) : '—';

const overviewLabels = {
  visitors: 'Visitantes', sessions: 'Sesiones', returning_visitors: 'Visitantes recurrentes',
  registered_visitors: 'Visitantes que ingresaron a su cuenta', activated_visitors: 'Visitantes que completaron una actividad',
  daily_active: 'Activos hoy', weekly_active: 'Activos en 7 días', monthly_active: 'Activos en 30 días',
};
const commerceLabels = {
  orders: 'Pedidos del período', checkout_created: 'Checkouts creados', approved_online: 'Compras en línea aprobadas',
  approved_gross_clp: 'Ingresos brutos aprobados (CLP)', approved_linked: 'Compras aprobadas asociadas a un visitante',
  manual_paid: 'Pedidos manuales pagados', free_grants: 'Entregas gratuitas', pending: 'Pagos pendientes',
  canceled: 'Pedidos cancelados o vencidos', failed: 'Pedidos con pago fallido',
  refunded_orders: 'Pedidos con reembolso', disputed_orders: 'Pedidos en disputa', granted: 'Accesos otorgados',
  known_refunds_clp: 'Reembolsos con monto confirmado (CLP)', refund_amount_unknown: 'Pedidos con reembolso de importe desconocido',
  net_collected_clp: 'Cobros netos en línea antes de comisiones (CLP)',
  delivered: 'Entregas confirmadas por Resend',
};
const funnelLabels = {
  entered: 'Visita a la landing', engaged: 'Sección con interacción', clicked: 'Llamada a la acción',
  form_started: 'Inicio del formulario', submitted: 'Formulario enviado', checkout: 'Checkout creado',
  payment: 'Pago aprobado', entitlement: 'Acceso otorgado', delivered: 'Entrega confirmada',
  study: 'Actividad completada tras la entrega',
};
const eventLabels = { source: 'Sitio', event_name: 'Evento', category: 'Categoría', events: 'Eventos', visitors: 'Visitantes', mean_score: 'Puntaje medio (%)' };
const acquisitionLabels = { model: 'Modelo', source: 'Fuente', medium: 'Medio', campaign: 'Campaña', content: 'Contenido', visitors: 'Visitantes' };
const orderLabels = { source: 'Fuente', medium: 'Medio', campaign: 'Campaña', content: 'Contenido', term: 'Término', orders: 'Pedidos', approved: 'Aprobados', refunded: 'Reembolsados', gross_clp: 'Bruto (CLP)' };
const promotionLabels = {
  source: 'Fuente', medium: 'Medio', campaign: 'Campaña', content: 'Contenido', term: 'Término',
  visitors: 'Visitantes medidos', sessions: 'Sesiones', engaged: 'Con interacción', intent: 'Con intención',
  checkouts: 'Checkouts', approved: 'Compras aprobadas', converted_visitors: 'Visitantes con compra vinculada',
  rate: 'Conversión medida', gross_clp: 'Bruto (CLP)',
};
const retentionLabels = { horizon: 'Día', eligible: 'Visitantes elegibles', returned: 'Regresaron' };
const optionalFilters = { source: 'Fuente UTM', medium: 'Medio UTM', campaign: 'Campaña', content: 'Contenido o influencer', term: 'Término', release: 'Versión', path: 'Ruta de aprendizaje' };
const tagsLabels = { utm_source: 'Fuente', utm_medium: 'Medio', utm_campaign: 'Campaña', utm_content: 'Contenido', utm_term: 'Término' };
const reportSections = {
  overview: 'Resumen', acquisition: 'Adquisición', conversion: 'Conversión', behavior: 'Comportamiento',
  learning: 'Aprendizaje', journeys: 'Recorridos', system: 'Sistema',
};

function metrics(values: Row, labels: Record<string, string>): string {
  return `<dl>${Object.entries(labels).map(([key, label]) => `<dt>${label}</dt><dd>${display(values[key])}</dd>`).join('')}</dl>`;
}

function table(rows: Row[], columns: Record<string, string>): string {
  if (!rows.length) return '<p>Sin datos para esta selección.</p>';
  return `<div class="analytics-table" tabindex="0"><table><thead><tr>${Object.values(columns).map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(row => `<tr>${Object.keys(columns).map(key => `<td>${display(row[key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function funnel(report: Report): string {
  const steps = Object.entries(funnelLabels);
  if (!report.funnel.entered) return '<p>Sin sesiones de landing con medición aceptada.</p>';
  return table(steps.map(([key, label], index) => {
    const current = report.commerce_linking_enabled === false && index >= 5 ? null : report.funnel[key];
    const previous = index ? report.funnel[steps[index - 1][0]] : current;
    return { stage: label, sessions: current, conversion: ratio(current, previous),
      drop: typeof current === 'number' && typeof previous === 'number' ? previous - current : null };
  }), { stage: 'Etapa', sessions: 'Sesiones', conversion: 'De etapa anterior', drop: 'Caída' });
}

function exportCsv(rows: Row[], columns: Record<string, string>, filename = 'english90-campanas.csv'): void {
  const quote = (value: Cell) => {
    const raw = String(value ?? '');
    return '"' + (/^[=+\-@\t\r]/.test(raw) ? "'" : '') + raw.replaceAll('"', '""') + '"';
  };
  const body = [Object.values(columns).map(quote).join(','),
    ...rows.map(row => Object.keys(columns).map(key => quote(row[key])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', body], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function promotionRows(report: Report): Row[] {
  return (report.promotions ?? []).map(row => ({
    ...row, source: row.source ?? 'Sin etiqueta',
    converted_visitors: report.commerce_linking_enabled === false ? null : row.converted_visitors,
    rate: report.commerce_linking_enabled === false ? null : ratio(row.converted_visitors, row.visitors),
  }));
}

function notificationHealth(notifications: Report['notifications']): string {
  if (!notifications) return '';
  if (!notifications.enabled) return '<h3>Avisos administrativos</h3><p>Desactivados en este sitio.</p>';
  if (notifications.unavailable) return '<h3>Avisos administrativos</h3><p>Estado temporalmente no disponible.</p>';
  const provider: Record<string, string> = {
    accepted: 'Aceptado por Resend', 'email.sent': 'Enviado', 'email.delivered': 'Entregado',
    'email.failed': 'Fallido', 'email.bounced': 'Rebotado', 'email.delivery_delayed': 'Demorado',
  };
  return `<h3>Avisos administrativos</h3>${metrics({
    recipient: notifications.recipients?.join(', ') ?? null, pending: notifications.pending ?? null,
    failed: notifications.failed ?? null, sent: notifications.last_sent ? date.format(new Date(notifications.last_sent)) : null,
    provider: provider[notifications.provider_status ?? ''] ?? null,
  }, { recipient: 'Destino de avisos activos', pending: 'Pendientes', failed: 'Requieren revisión',
    sent: 'Último envío', provider: 'Estado del último envío' })}
    <button type="button" class="account-secondary" data-admin-test>Enviar aviso de prueba</button>
    <p role="status" data-admin-test-status></p>`;
}

function bindPromotionBuilder(view: HTMLElement): void {
  const form = view.querySelector<HTMLFormElement>('#promotion-link')!;
  const output = view.querySelector<HTMLInputElement>('#promotion-url')!;
  const status = form.querySelector<HTMLElement>('[role=status]')!;
  const copy = form.querySelector<HTMLButtonElement>('[data-copy-promotion]')!;
  form.oninput = () => { output.value = ''; copy.disabled = true; status.textContent = ''; };
  form.onsubmit = event => {
    event.preventDefault();
    const params = new URLSearchParams();
    const formData = new FormData(form);
    for (const key of campaignKeys) params.set(key, String(formData.get(key) ?? ''));
    const campaign = readCampaign(params);
    if (!campaign.utm_source || !campaign.utm_medium || !campaign.utm_campaign ||
        campaignKeys.some(key => params.get(key)?.trim() && !campaign[key])) {
      status.textContent = 'Usa letras, números, puntos, guiones o guiones bajos. Ejemplo: instagram o lanzamiento_dic.';
      return;
    }
    const destination = formData.get('destination');
    const site = destination === 'platform' ? promotionOrigins.platform :
      destination === 'landing' ? promotionOrigins.landing : promotionOrigins.landing + '/comprar/';
    output.value = withCampaign(new URL(site), campaign).href;
    copy.disabled = false;
    status.textContent = 'Enlace listo.';
  };
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(output.value);
      status.textContent = 'Enlace copiado.';
    } catch {
      output.select();
      status.textContent = 'Copia el enlace seleccionado.';
    }
  };
}

function renderResults(report: Report): string {
  const engagement = report.events.filter(row => row.source === 'landing');
  const learning = report.events.filter(row => /^(lesson_|study_|activity_|exercise_|assessment_|vocabulary_|tool_|learning_)/.test(String(row.event_name)));
  const health = { ...report.health, latest_event: report.health.latest_event ? date.format(new Date(String(report.health.latest_event))) : null };
  const sectionOrder = ['hero', 'purchase', 'benefits', 'footer'];
  const sections = sectionOrder.map(section => ({
    section,
    viewed: engagement.find(e => e.event_name === 'section_viewed' && e.category === section)?.visitors ?? 0,
    engaged: engagement.find(e => e.event_name === 'section_engaged' && e.category === section)?.visitors ?? 0,
  }));
  const comparison = report.previous?.visitors ? `<h3>Período anterior</h3>${metrics(report.previous,
    { visitors: 'Visitantes', sessions: 'Sesiones', activated_visitors: 'Visitantes que completaron una actividad', approved_online: 'Compras en línea aprobadas' })}` : '';
  return `<p>Entorno: <strong>${html(report.environment)}</strong>. ${date.format(new Date(report.since))} a ${date.format(new Date(report.until))} · America/Santiago.</p>
    ${report.commerce_linking_enabled === false ? '<p>La medición de visitas está activa. La vinculación de visitas con compras está pendiente de validación. Los totales de pedidos y pagos siguen disponibles.</p>' : ''}
    <section id="analytics-overview"><h2>Resumen</h2>${report.overview.visitors ? metrics(report.overview, overviewLabels) : '<p>Sin eventos de uso en el período.</p>'}
    ${metrics(report.commerce_linking_enabled === false ? { ...report.commerce, approved_linked: null } : report.commerce, commerceLabels)}
    <p>Aprobación por checkout: ${ratio(report.commerce.approved_online, report.commerce.checkout_created)}. Entrega confirmada por acceso otorgado: ${ratio(report.commerce.delivered, report.commerce.granted)}.</p>
    <p>El bruto incluye pagos acreditados. Un importe faltante o un pago en disputa deja el neto sin calcular.</p>${comparison}</section>
    <section id="analytics-acquisition"><h2>Adquisición</h2><div data-promotion-builder></div>
    <div><h3>Promociones</h3>${table(promotionRows(report), promotionLabels)}
    <p>Cada sesión se asigna a su última campaña observada. La conversión medida usa solo compras verificadas vinculadas al visitante, sesión y campaña. El total aprobado incluye también compras etiquetadas sin medición de visita.</p>
    <button type="button" class="account-secondary" data-export-promotions ${report.promotions?.length ? '' : 'disabled'}>Exportar rendimiento (CSV)</button></div>
    <h3>Primer y último contacto</h3>${table(report.acquisition, acquisitionLabels)}
    <h3>Campañas por pedido</h3>${table(report.order_campaigns, orderLabels)}
    <button type="button" class="account-secondary" data-export ${report.order_campaigns.length ? '' : 'disabled'}>Exportar campañas (CSV)</button></section>
    <section id="analytics-conversion"><h2>Conversión</h2><h3>Embudo secuencial</h3>${funnel(report)}
    <p>El embudo sigue una sesión y un pedido asociado. Los flujos que omiten una etapa aparecen en Resumen. Compras pendientes figuran aparte.</p>
    <p>Tiempo medio desde el pedido hasta el pago: ${display(report.funnel.payment_seconds)} s.</p>
    <h3>Interrupciones inferidas</h3>
    ${metrics(report.abandonment, { landing_without_intent: 'Sesiones de landing sin señal de compra tras 30 min',
      form_without_submission: 'Sesiones con formulario sin envío tras 30 min', account_without_auth: 'Visitantes sin acceso confirmado tras 48 h',
      study_without_completion: 'Sesiones de estudio sin finalización tras 30 min', inactive_students: 'Visitantes con última actividad hace más de 7 días' })}
    <p>Se revisan cuando hay actividad posterior. Los pagos pendientes se muestran aparte.</p></section>
    <section id="analytics-behavior"><h2>Comportamiento</h2><h3>Landing</h3>${engagement.length ? table(sections, { section: 'Sección', viewed: 'Visitantes expuestos', engaged: 'Visitantes con interacción' }) : '<p>Sin medición de secciones.</p>'}${table(engagement, eventLabels)}
    <h3>Última sección tras 30 minutos sin checkout asociado</h3>${table(report.last_landing_section, { section: 'Sección', sessions: 'Sesiones' })}</section>
    <section id="analytics-learning"><h2>Aprendizaje</h2>${metrics(report.study_time, { mean_seconds: 'Segundos activos medios por sesión', median_seconds: 'Mediana de segundos activos por sesión' })}${table(learning, { ...eventLabels, accuracy: 'Aciertos (%)', retries: 'Reintentos' })}
    <h3>Retención</h3><p>Retorno a una actividad completada en el día exacto del horizonte. Solo incluye días de observación completos.</p>
    ${table(report.retention.map(row => ({ ...row, rate: ratio(row.returned, row.eligible) })), { ...retentionLabels, rate: 'Retención' })}</section>
    <section id="analytics-journeys"><h2>Recorridos</h2><h3>Recorrido del visitante</h3>${table(report.journey.map(row => ({
      at: date.format(new Date(String(row.occurred_at))), source: row.source, route: row.route, event: row.event_name,
      detail: Object.entries(row.properties).map(([key, value]) => key + '=' + value).join(' · '),
    })), { at: 'Hora', source: 'Sitio', route: 'Ruta', event: 'Evento', detail: 'Detalle' })}
    ${table(report.journey_orders.map(row => ({ at: date.format(new Date(String(row.created_at))), status: row.status, method: row.payment_method })),
      { at: 'Pedido creado', status: 'Estado', method: 'Forma de pago' })}</section>
    <section id="analytics-system"><h2>Sistema</h2><h3>Salud de medición</h3>${metrics(health, { latest_event: 'Última recepción', events: 'Eventos guardados',
      duplicates: 'Eventos duplicados descartados', average_delay_seconds: 'Demora media (segundos)' })}
    <p>Los errores de validación o recepción se registran por categoría en Vercel.</p>
    ${notificationHealth(report.notifications)}</section>`;
}

export async function renderReport(
  view: HTMLElement, shell: (content: string) => string,
  request: (parameters: object) => Promise<Report>, testNotification: () => Promise<unknown>,
): Promise<void> {
  view.innerHTML = shell('<h1>Informe privado</h1><p role="status">Comprobando acceso…</p>');
  const initial = view.querySelector('[role=status]')!;
  let first: Report;
  try { first = await request({ days: 30 }); }
  catch {
    if (initial.isConnected) initial.textContent = 'El informe no está disponible para esta cuenta o entorno.';
    return;
  }
  if (!initial.isConnected) return;
  view.innerHTML = shell(`<div class="analytics-report"><h1>Analítica de English90</h1>
    <nav aria-label="Secciones del informe" class="analytics-sections">${Object.entries(reportSections)
      .map(([id,label]) => `<a href="#analytics-${id}">${label}</a>`).join('')}</nav>
    <details id="analytics-builder"><summary>Crear enlace de promoción</summary><form id="promotion-link">
      <fieldset><legend>Datos de la campaña</legend>
      <label>Destino <select name="destination"><option value="purchase">Compra directa</option><option value="landing">Landing de venta</option><option value="platform">Plataforma de práctica</option></select></label>
      ${campaignKeys.map((key, index) => `<label>${tagsLabels[key]}<input name="${key}" maxlength="100" ${index < 3 ? 'required' : ''}></label>`).join('')}
      <button type="submit" class="sales-cta">Generar enlace</button>
      </fieldset><label>Enlace de promoción<input id="promotion-url" readonly></label>
      <button type="button" data-copy-promotion class="account-secondary" disabled>Copiar enlace</button>
      <p role="status"></p>
    </form></details><form id="analytics-filters">
    <fieldset><legend>Filtros del informe</legend>
      <label>Período <select name="days"><option>7</option><option selected>30</option><option>60</option><option>90</option></select></label>
      ${Object.entries(optionalFilters).map(([key, label]) => `<label>${label}<input name="${key}" maxlength="100"></label>`).join('')}
      <label>Sitio <select name="site"><option value="">Todos</option><option value="landing">Landing</option><option value="platform">Plataforma</option></select></label>
      <label>Dispositivo <select name="device"><option value="">Todos</option><option value="mobile">Móvil</option><option value="tablet">Tablet</option><option value="desktop">Escritorio</option></select></label>
      <label>Audiencia <select name="audience"><option value="">Todas</option><option value="paid">Pago verificado</option><option value="free">Sin pago asociado</option></select></label>
      <label>ID de visitante (opcional)<input name="visitor" maxlength="36"></label>
      <button type="submit" class="sales-cta">Aplicar</button>
    </fieldset></form><p role="status"></p><div id="analytics-results"></div></div>`);
  const form = view.querySelector<HTMLFormElement>('#analytics-filters')!;
  const status = form.nextElementSibling as HTMLElement;
  const results = view.querySelector<HTMLElement>('#analytics-results')!;
  const builder = view.querySelector<HTMLElement>('#analytics-builder')!;
  bindPromotionBuilder(view);
  const show = (data: Report) => {
    results.innerHTML = renderResults(data);
    results.querySelector('[data-promotion-builder]')!.append(builder);
    results.querySelector<HTMLButtonElement>('[data-export]')!.onclick = () => exportCsv(data.order_campaigns, orderLabels);
    results.querySelector<HTMLButtonElement>('[data-export-promotions]')!.onclick = () =>
      exportCsv(promotionRows(data), promotionLabels, 'english90-promociones.csv');
    const test = results.querySelector<HTMLButtonElement>('[data-admin-test]');
    if (test) test.onclick = async () => {
      const result = results.querySelector<HTMLElement>('[data-admin-test-status]')!;
      test.disabled = true;
      try {
        await testNotification();
        result.textContent = 'Aviso de prueba en cola. Actualiza el informe para consultar su estado.';
      } catch {
        result.textContent = 'No se pudo solicitar otro aviso. El límite es una prueba por hora.';
        test.disabled = false;
      }
    };
  };
  show(first);
  form.onsubmit = async event => {
    event.preventDefault();
    const { days, visitor, ...params } = Object.fromEntries(new FormData(form));
    const filters = Object.fromEntries(Object.entries(params).flatMap(([key, value]) =>
      typeof value === 'string' && value.trim() ? [[key, value.trim().toLowerCase()]] : []));
    const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
    submit.disabled = true;
    status.textContent = 'Actualizando informe…';
    try {
      show(await request({ days: Number(days), ...(visitor ? { visitor: String(visitor).trim() } : {}), filters }));
      status.textContent = '';
    } catch { status.textContent = 'No pudimos cargar esta selección. Revisa los filtros o vuelve a intentar.'; }
    finally { submit.disabled = false; }
  };
}
