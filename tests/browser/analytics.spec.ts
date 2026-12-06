import { test, expect } from '@playwright/test';

const campaign = {
  utm_source: 'instagram', utm_medium: 'influencer',
  utm_campaign: 'english90_lanzamiento', utm_content: 'macalirvi_dm',
};
const search = new URLSearchParams(campaign).toString();

test('Maca campaign survives the landing header and reaches the existing checkout without analytics consent', async ({ page }) => {
  const requests: { action: string | null; body: Record<string, unknown> }[] = [];
  await page.route('**/api/commerce?*', async route => {
    const action = new URL(route.request().url()).searchParams.get('action');
    if (action === 'config') {
      await route.fulfill({ json: { enabled: true, analyticsEnabled: true, environment: 'production' } });
      return;
    }
    requests.push({ action, body: route.request().postDataJSON() });
    await route.fulfill({ status: 503, json: { error: 'sales_disabled' } });
  });
  await page.goto('/landing.html?' + search);
  await expect(page.getByRole('button', { name: 'Rechazar' })).toBeVisible();
  await page.getByRole('button', { name: 'Rechazar' }).click();
  await page.locator('header').getByRole('link', { name: 'English90 · Inicio' }).click();
  await expect(page).toHaveURL(/\/comprar\/$/);
  await page.getByLabel('Tu correo electrónico', { exact: true }).fill('fixture@example.com');
  await page.getByLabel('Acepto los').check();
  await page.getByRole('button', { name: 'Quiero English90' }).click();
  await page.getByRole('button', { name: 'Confirmar correo e ir a Mercado Pago' }).click();
  await expect(page.getByText('Las compras todavía no están habilitadas.')).toBeVisible();
  expect(requests.map(request => request.action)).toEqual(['checkout']);
  expect(requests[0].body.attribution).toEqual(campaign);
  expect(requests[0].body).not.toHaveProperty('analytics_session');
});

test('promotion visits retain first touch and the last non-direct touch in one browser', async ({ page }) => {
  const configurations: Array<[string, string, string, string]> = [
    ['instagram', 'influencer', 'english90_lanzamiento', 'macalirvi_dm'],
    ['instagram', 'influencer', 'english90_lanzamiento', 'macalirvi_story'],
    ['instagram', 'influencer', 'english90_lanzamiento', 'influencer_2'],
    ['instagram', 'organic_social', 'english90_lanzamiento', 'profile'],
    ['tiktok', 'paid_social', 'english90_lanzamiento', 'video_1'],
    ['whatsapp', 'referral', 'english90_lanzamiento', 'outreach'],
    ['newsletter', 'email', 'english90_lanzamiento', 'edition_1'],
  ];
  const views: { id: string; session: string; attribution?: { first: typeof campaign; last: typeof campaign } }[] = [];
  await page.route('**/api/commerce?*', async route => {
    const action = new URL(route.request().url()).searchParams.get('action');
    if (action === 'analytics-events') {
      views.push(...route.request().postDataJSON().events.filter((event: { name: string }) => event.name === 'page_viewed'));
      await route.fulfill({ json: { inserted: 1 } });
    } else await route.fulfill({ json: { enabled: false, analyticsEnabled: true, environment: 'sandbox' } });
  });
  for (const [i, [source, medium, name, content]] of configurations.entries()) {
    const tags = { utm_source: source, utm_medium: medium, utm_campaign: name, utm_content: content };
    await page.goto((i % 2 === 0 ? '/comprar/' : '/landing.html') + '?' + new URLSearchParams(tags));
    if (i === 0) await page.getByRole('button', { name: 'Aceptar' }).click();
    await expect.poll(() => views.length).toBe(i + 1);
    expect(views[i].attribution).toEqual({ first: campaign, last: tags });
  }
  await page.goto('/comprar/');
  await expect.poll(() => views.length).toBe(8);
  expect(views[7].attribution).toEqual(views[6].attribution);
  expect(new Set(views.map(view => view.session)).size).toBe(1);
  expect(new Set(views.map(view => view.id)).size).toBe(8);
});

test('opt-in shares visitor and session across both hosts and withdrawal stops capture', async ({ context, page, baseURL }) => {
  const requests: { origin: string; action: string | null; body: string }[] = [];
  const pattern = /^https:\/\/(english90|english90-landing)\.imrtech\.xyz\//;
  await context.route(pattern, async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/commerce') {
      const action = url.searchParams.get('action');
      if (action === 'config') {
        await route.fulfill({ json: { enabled: false, analyticsEnabled: true, environment: 'sandbox' } });
        return;
      }
      requests.push({ origin: url.origin, action, body: route.request().postData() ?? '' });
      await route.fulfill({ json: { inserted: 1 } });
      return;
    }
    const path = url.pathname === '/' && url.hostname === 'english90-landing.imrtech.xyz' ? '/landing.html' : url.pathname;
    const response = await route.fetch({ url: new URL(path, baseURL!).href });
    await route.fulfill({ response });
  });
  await page.goto('https://english90-landing.imrtech.xyz/?' + search);
  await page.getByRole('button', { name: 'Aceptar' }).click();
  await expect.poll(() => requests.some(request => request.body.includes('macalirvi_dm'))).toBe(true);
  const landing = requests.find(request => request.body.includes('macalirvi_dm'))!;
  expect(landing.body).not.toContain('fixture@example.com');
  const visitor = (await context.cookies('https://english90-landing.imrtech.xyz/')).find(cookie => cookie.name === 'e90_analytics_visitor')?.value;
  expect(visitor).toMatch(/^[a-f0-9-]{36}$/);
  await page.goto('https://english90.imrtech.xyz/#/daily');
  await expect.poll(() => requests.some(request => request.origin === 'https://english90.imrtech.xyz' && request.body.includes('daily'))).toBe(true);
  const trainer = requests.find(request => request.origin === 'https://english90.imrtech.xyz' && request.body.includes('daily'))!;
  const trainerCookies = await context.cookies('https://english90.imrtech.xyz/');
  expect(trainerCookies.find(cookie => cookie.name === 'e90_analytics_visitor')?.value).toBe(visitor);
  expect(JSON.parse(trainer.body).events[0].session).toBe(JSON.parse(landing.body).events[0].session);
  await page.goto('https://english90.imrtech.xyz/cookies/');
  await page.getByRole('button', { name: 'Rechazar' }).click();
  await expect.poll(() => requests.find(request => request.action === 'analytics-forget')?.body).toContain(visitor);
  await page.goto('https://english90-landing.imrtech.xyz/');
  await expect(page.getByRole('button', { name: 'Aceptar' })).toHaveCount(0);
  const cookies = await context.cookies('https://english90-landing.imrtech.xyz/');
  expect(cookies.find(cookie => cookie.name === 'e90_analytics_preference')?.value).toBe('no');
  expect(cookies.some(cookie => cookie.name === 'e90_analytics_visitor')).toBe(false);
});

test('the private report renders only after the API authorizes the signed-in account', async ({ page }) => {
  let authorized = false;
  await page.addInitScript(() => {
    localStorage.setItem('sb-fixture-auth-token', JSON.stringify({
      access_token: 'fixture-admin-request', refresh_token: 'fixture-refresh',
      expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'fixture' },
    }));
  });
  await page.route('**/api/commerce?*', async route => {
    const action = new URL(route.request().url()).searchParams.get('action');
    if (action !== 'analytics-report') {
      await route.fulfill({ json: { analyticsEnabled: false, supabaseUrl: 'https://fixture.supabase.co', supabaseKey: 'fixture' } });
      return;
    }
    expect((await route.request().allHeaders()).authorization).toBe('Bearer fixture-admin-request');
    if (!authorized) {
      await route.fulfill({ status: 403, json: { error: 'forbidden' } });
      return;
    }
    await route.fulfill({ json: {
      environment: 'sandbox', since: '2026-11-15T00:00:00Z', until: '2026-12-05T00:00:00Z',
      overview: { visitors: 1 }, commerce: { orders: 1, approved_online: 1, approved_gross_clp: 59990 },
      funnel: {}, abandonment: {}, last_landing_section: [], events: [], acquisition: [], order_campaigns: [
        { source: 'instagram', content: 'macalirvi_dm', orders: 1, approved: 1, gross_clp: 59990 },
      ],
      retention: [], study_time: {}, journey: [], journey_orders: [], health: {},
    } });
  });
  await page.goto('/cuenta/?view=analytics');
  await expect(page.getByRole('status')).toHaveText('El informe no está disponible para esta cuenta o entorno.');
  await expect(page.getByText('Ingresos brutos aprobados')).toHaveCount(0);
  authorized = true;
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Analítica de English90' })).toBeVisible();
  const sections = page.getByRole('navigation', { name: 'Secciones del informe' });
  await expect(sections.getByRole('link')).toHaveText([
    'Resumen', 'Adquisición', 'Conversión', 'Comportamiento', 'Aprendizaje', 'Recorridos', 'Sistema',
  ]);
  await sections.getByRole('link', { name: 'Adquisición' }).click();
  await expect(page).toHaveURL(/#analytics-acquisition$/);
  await expect(page.getByRole('cell', { name: 'macalirvi_dm' })).toBeVisible();
  await page.getByText('Crear enlace de promoción', { exact: true }).click();
  const generator = page.locator('#promotion-link');
  await generator.getByLabel('Fuente', { exact: true }).fill('TikTok');
  await generator.getByLabel('Medio', { exact: true }).fill('paid_social');
  await generator.getByLabel('Campaña', { exact: true }).fill('Lanzamiento');
  await generator.getByLabel('Contenido', { exact: true }).fill('video_2');
  await generator.getByRole('button', { name: 'Generar enlace' }).click();
  await expect(generator.getByLabel('Enlace de promoción')).toHaveValue(
    'https://english90-landing.imrtech.xyz/comprar/?utm_source=tiktok&utm_medium=paid_social&utm_campaign=lanzamiento&utm_content=video_2');
  await generator.getByLabel('Destino').selectOption('landing');
  await generator.getByRole('button', { name: 'Generar enlace' }).click();
  await expect(generator.getByLabel('Enlace de promoción')).toHaveValue(
    'https://english90-landing.imrtech.xyz/?utm_source=tiktok&utm_medium=paid_social&utm_campaign=lanzamiento&utm_content=video_2');
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Exportar campañas (CSV)' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('english90-campanas.csv');
});

test('a tagged Trainer promotion reaches the landing and checkout without enabling behavioral collection', async ({ context, page, baseURL }) => {
  const attribution = {utm_source:'newsletter',utm_medium:'email',utm_campaign:'diciembre',utm_content:'edicion_1'};
  let checkout: unknown;
  let tracked = 0;
  await context.route(/^https:\/\/(english90|english90-landing)\.imrtech\.xyz\//, async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/commerce') {
      const action = url.searchParams.get('action');
      if (action === 'checkout') {
        checkout = route.request().postDataJSON().attribution;
        await route.fulfill({ status: 503, json: { error: 'sales_disabled' } });
      } else {
        if (action === 'analytics-events') tracked++;
        await route.fulfill({ json: { enabled: true, analyticsEnabled: false, environment: 'sandbox' } });
      }
      return;
    }
    const path = url.pathname === '/' && url.hostname === 'english90-landing.imrtech.xyz' ? '/landing.html' : url.pathname;
    await route.fulfill({ response: await route.fetch({ url: new URL(path, baseURL!).href }) });
  });
  await page.goto('https://english90.imrtech.xyz/?' + new URLSearchParams(attribution));
  await page.getByText('Explorar situaciones y más recursos', { exact: true }).click();
  const link = page.getByRole('link', { name: 'Conocer el programa de 90 días' });
  await link.click();
  await expect(page).toHaveURL('https://english90-landing.imrtech.xyz/?' + new URLSearchParams(attribution));
  await page.getByLabel('Tu correo electrónico', { exact: true }).fill('fixture@example.com');
  await page.getByLabel('Acepto los').check();
  await page.getByRole('button', { name: 'Quiero English90' }).click();
  await page.getByRole('button', { name: 'Confirmar correo e ir a Mercado Pago' }).click();
  await expect.poll(() => checkout).toEqual(attribution);
  expect(tracked).toBe(0);
});

test('a queued event is discarded when the browser rotates its visitor identity', async ({ page, context }) => {
  await page.clock.install();
  const events: { name: string }[] = [];
  await page.route('**/api/commerce?*', async route => {
    const action = new URL(route.request().url()).searchParams.get('action');
    if (action === 'analytics-events') {
      events.push(...route.request().postDataJSON().events);
      await route.fulfill({ json: { inserted: 1 } });
      return;
    }
    await route.fulfill({ json: { enabled: false, analyticsEnabled: true, environment: 'sandbox' } });
  });
  await page.goto('/comprar/');
  await page.getByRole('button', { name: 'Aceptar' }).click();
  await page.clock.runFor(1600);
  await expect.poll(() => events.some(event => event.name === 'page_viewed')).toBe(true);
  await page.getByRole('link', { name: 'Quiero mi guía English90' }).click();
  await context.addCookies([{ name: 'e90_analytics_visitor', value: '93999624-7933-4fc5-9adc-05be9b1db298',
    domain: new URL(page.url()).hostname, path: '/' }]);
  await page.clock.runFor(1700);
  expect(events.some(event => event.name === 'cta_clicked')).toBe(false);
  await page.getByRole('link', { name: 'Quiero mi guía English90' }).click();
  await page.clock.runFor(1600);
  await expect.poll(() => events.filter(event => event.name === 'cta_clicked')).toHaveLength(1);
});
