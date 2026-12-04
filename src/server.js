'use strict';
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { ZodError } = require('zod');
const { migrate, pool, assertSafeRole } = require('./db');
const { seed } = require('./seed');
const { HttpError, sseHandler } = require('./core');
const auth = require('./routes/auth');

function createApp() {
  const app = express();
  app.set('trust proxy', process.env.TRUST_PROXY === '1');
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
    res.setHeader('Permissions-Policy', 'fullscreen=(self)');
    next();
  });
  // POS-i u zhvendos në një server tjetër: kjo kopje nuk pranon më asgjë dhe dërgon te adresa e re.
  // (Aktivizohet vetëm kur vendoset MOVED_TO; /api/health mbetet që kontrollet automatike të vazhdojnë.)
  const movedTo = (process.env.MOVED_TO || '').replace(/\/+$/, '');
  if (/^https:\/\/[^\s"'<>]+$/.test(movedTo)) {
    app.use((req, res, next) => {
      if (req.path === '/api/health') return next();
      res.setHeader('Cache-Control', 'no-store');
      if (req.path.startsWith('/api/')) return res.status(410).json({ error: `POS-i u zhvendos. Hapeni këtu: ${movedTo}` });
      if (req.path === '/sw.js') return res.type('application/javascript').send("self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.registration.unregister()));");
      res.type('html').send(`<!DOCTYPE html><html lang="sq"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="4;url=${movedTo}/"><title>POS-i u zhvendos</title>
<style>html,body{height:100%;margin:0;background:#141517;color:#e9e6df;font:17px/1.5 system-ui,"Segoe UI",sans-serif}
main{min-height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;text-align:center;padding:24px;box-sizing:border-box}
h1{margin:0;font-size:28px}p{margin:0;color:#a7a49c;max-width:520px}a{padding:16px 30px;border-radius:12px;background:#e9e6df;color:#141517;font-weight:700;text-decoration:none;font-size:18px}
code{color:#e9e6df}</style></head><body><main>
<h1>POS-i u zhvendos në adresën e re</h1>
<p>Kjo adresë nuk përdoret më. Po ju dërgojmë te adresa e re…</p>
<a href="${movedTo}/">Hape POS-in e ri</a>
<p>Në adresën e re shtypni <b>Instalo</b> lart djathtas, që ikona në desktop të hapë POS-in e ri. Ikonën e vjetër mund ta fshini.</p>
<p><code>${movedTo}</code></p></main></body></html>`);
    });
  }
  app.use(cookieParser());

  const api = express.Router();
  api.use((req, res, next) => (req.path === '/system/restore' ? next() : express.json({ limit: '1mb' })(req, res, next)));
  // Mbrojtje CSRF: çdo kërkesë që ndryshon diçka duhet të ketë këtë header (shfletuesi nuk e dërgon nga faqe të huaja)
  api.use((req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('X-Requested-With') !== 'pos') return next(new HttpError(403, 'Kërkesë e pavlefshme.'));
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  api.use(auth.authenticate);
  api.use('/auth', auth.router);
  // një pyetje e vërtetë në databazë: mban aktiv edhe projektin falas të Supabase kur thirret periodikisht
  api.get('/health', async (req, res) => { await pool.query('SELECT count(*) FROM businesses'); res.json({ ok: true }); });
  api.use(auth.requireAuth);
  api.get('/events', sseHandler);
  api.use(require('./routes/businesses').router);
  // gjithçka tjetër kërkon një lokal aktiv (superadmini zgjedh lokalin te "Lokalet")
  api.use((req, res, next) => (/^\/(businesses|system|roles)(\/|$)/.test(req.path) ? next() : auth.requireBusiness(req, res, next)));
  api.use(require('./routes/orders').router);
  api.use(require('./routes/backfill').router);
  api.use(require('./routes/catalog').router);
  api.use(require('./routes/inventory').router);
  api.use(require('./routes/register').router);
  api.use(require('./routes/reports').router);
  api.use(require('./routes/admin').router);
  api.use(require('./routes/fiscal').router);
  api.use((req, res, next) => next(new HttpError(404, 'Shërbimi nuk ekziston.')));
  app.use('/api', api);

  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', maxAge: '1h',
    // kodi (js/css/html) kontrollohet çdo herë me ETag (304 nëse s'ka ndryshuar): përditësimet arrijnë menjëherë në çdo pajisje; fotot ruhen 1 orë
    setHeaders: (res, file) => { if (/(\.js|\.css|\.html|\.webmanifest)$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); } }));
  app.get(/^\/(?!api\/).*/, (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, '..', 'public', 'index.html')); });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ZodError) {
      const i = err.issues[0];
      return res.status(400).json({ error: i.message && !/^(Invalid|Expected|Too)/.test(i.message) ? i.message : `Fushë e pavlefshme: ${i.path.join('.') || 'të dhënat'}`, issues: err.issues });
    }
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON i pavlefshëm.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Skedari është shumë i madh.' });
    if (err.code === 'P0001') return res.status(409).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Ndodhi një gabim në server. Provoni përsëri.' });
  });
  return app;
}

async function start() {
  await assertSafeRole();
  await migrate();
  await seed();
  require('./fiscal/service').startWorker();
  const port = Number(process.env.PORT || 3000);
  const server = createApp().listen(port, process.env.HOST || '0.0.0.0', () => console.log(`POS po punon në http://localhost:${port}`));
  const stop = () => server.close(() => pool.end().then(() => process.exit(0)));
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  return server;
}

if (require.main === module) start().catch(e => { console.error(e); process.exit(1); });
module.exports = { createApp, start };
