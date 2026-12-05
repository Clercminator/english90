import './theme';
import { connectAdvertising } from './advertising';
import { analyticsPage } from './analytics';

const ads = connectAdvertising();
if (document.body.dataset.article === 'true') ads.setPlacement('article');
const infoRoutes: Record<string, string> = { '/cookies/': 'cookies', '/privacidad/': 'privacy', '/contacto/': 'contact', '/terminos/': 'terms' };
analyticsPage(infoRoutes[location.pathname] ?? (document.body.dataset.article === 'true' ? 'article' : 'info'));
