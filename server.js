// Zero-dependency server: static files + Meteomatics OAuth (authorization code + PKCE)
// + a thin /api proxy so the browser never sees the client secret or hits CORS.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 8080;
const CFG = {
  clientId: process.env.METEOMATICS_OAUTH_CLIENT_ID,
  clientSecret: process.env.METEOMATICS_OAUTH_CLIENT_SECRET, // optional for public clients
  authorizeUrl: process.env.METEOMATICS_OAUTH_AUTHORIZE_URL,
  tokenUrl: process.env.METEOMATICS_OAUTH_TOKEN_URL,
  scope: process.env.METEOMATICS_OAUTH_SCOPE || '',
  redirectUri: process.env.METEOMATICS_OAUTH_REDIRECT_URI || `http://localhost:${PORT}/auth/callback`,
  apiBase: process.env.METEOMATICS_API_BASE || 'https://api.meteomatics.com',
};
const oauthConfigured = !!(CFG.clientId && CFG.authorizeUrl && CFG.tokenUrl);

const sessions = new Map();   // sid -> { token, expires, pkce }
const WEB = path.join(__dirname, 'web');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

const b64u = b => b.toString('base64url');
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=')).filter(a => a[0]));
}
function session(req, res, create) {
  let sid = cookies(req).sid;
  if (!sid || !sessions.has(sid)) {
    if (!create) return null;
    sid = b64u(crypto.randomBytes(24));
    sessions.set(sid, {});
    res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Lax; Path=/`);
  }
  return sessions.get(sid);
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/auth/status') {
    const s = session(req, res, false);
    return json(res, 200, { oauthConfigured, connected: !!(s && s.token && s.expires > Date.now()) });
  }

  if (url.pathname === '/auth/login') {
    if (!oauthConfigured) return json(res, 501, { error: 'OAuth is not configured. Set METEOMATICS_OAUTH_* env vars (see README).' });
    const s = session(req, res, true);
    s.verifier = b64u(crypto.randomBytes(32));
    s.state = b64u(crypto.randomBytes(16));
    const challenge = b64u(crypto.createHash('sha256').update(s.verifier).digest());
    const u = new URL(CFG.authorizeUrl);
    u.search = new URLSearchParams({
      response_type: 'code', client_id: CFG.clientId, redirect_uri: CFG.redirectUri,
      state: s.state, code_challenge: challenge, code_challenge_method: 'S256',
      ...(CFG.scope ? { scope: CFG.scope } : {}),
    }).toString();
    res.writeHead(302, { Location: u.toString() }); return res.end();
  }

  if (url.pathname === '/auth/callback') {
    const s = session(req, res, false);
    if (!s || !s.state || url.searchParams.get('state') !== s.state) return json(res, 400, { error: 'Bad OAuth state' });
    const body = new URLSearchParams({
      grant_type: 'authorization_code', code: url.searchParams.get('code') || '',
      redirect_uri: CFG.redirectUri, client_id: CFG.clientId, code_verifier: s.verifier,
      ...(CFG.clientSecret ? { client_secret: CFG.clientSecret } : {}),
    });
    const r = await fetch(CFG.tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (!r.ok) return json(res, 502, { error: 'Token exchange failed', status: r.status });
    const t = await r.json();
    s.token = t.access_token;
    s.expires = Date.now() + (t.expires_in || 3600) * 1000 - 30000;
    delete s.verifier; delete s.state;
    res.writeHead(302, { Location: '/' }); return res.end();
  }

  if (url.pathname === '/auth/logout') {
    const s = session(req, res, false);
    if (s) { delete s.token; delete s.expires; }
    return json(res, 200, { ok: true });
  }

  // Authenticated proxy: /api/<meteomatics path> -> api.meteomatics.com/<path>
  if (url.pathname.startsWith('/api/')) {
    const s = session(req, res, false);
    if (!s || !s.token || s.expires < Date.now()) return json(res, 401, { error: 'Not connected to Meteomatics' });
    const target = CFG.apiBase + url.pathname.slice(4) + url.search;
    const r = await fetch(target, { headers: { Authorization: `Bearer ${s.token}` } });
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json' });
    return res.end(Buffer.from(await r.arrayBuffer()));
  }

  // Static
  let p = path.normalize(path.join(WEB, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!p.startsWith(WEB) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
}

http.createServer((req, res) => handle(req, res).catch(e => { console.error(e); json(res, 500, { error: String(e) }); }))
  .listen(PORT, () => console.log(`Outlook map on http://localhost:${PORT}  (OAuth ${oauthConfigured ? 'configured' : 'NOT configured – demo data only'})`));
