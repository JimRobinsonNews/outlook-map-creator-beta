// Zero-dependency server: static files + "Connect to Meteomatics" via the Meteomatics MCP server's
// OAuth 2.1 (dynamic client registration + authorization code + PKCE, scope weather:read),
// plus a /mcp proxy so the browser never holds the token.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 8080;
const MCP_BASE = process.env.METEOMATICS_MCP_BASE || 'https://mcp.meteomatics.com';
const MCP_URL = MCP_BASE + '/mcp';
const REDIRECT_URI = process.env.METEOMATICS_OAUTH_REDIRECT_URI || `http://localhost:${PORT}/auth/callback`;
const SCOPE = 'weather:read';

const sessions = new Map();   // sid -> { token, refresh, expires, verifier, state }
const WEB = path.join(__dirname, 'web');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const b64u = b => b.toString('base64url');
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

let meta = null, clientId = process.env.METEOMATICS_OAUTH_CLIENT_ID || null;
async function discover() {
  if (!meta) meta = await (await fetch(MCP_BASE + '/.well-known/oauth-authorization-server')).json();
  if (!clientId) {   // RFC 7591 dynamic registration (public client, PKCE)
    const r = await fetch(meta.registration_endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Outlook Map Creator', redirect_uris: [REDIRECT_URI], grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'], token_endpoint_auth_method: 'none', scope: SCOPE }),
    });
    if (!r.ok) throw new Error('Client registration failed: ' + r.status + ' ' + await r.text());
    clientId = (await r.json()).client_id;
  }
  return meta;
}

function cookies(req) { return Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=')).filter(a => a[0])); }
function session(req, res, create) {
  let sid = cookies(req).sid;
  if (!sid || !sessions.has(sid)) {
    if (!create) return null;
    sid = b64u(crypto.randomBytes(24)); sessions.set(sid, {});
    res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Lax; Path=/`);
  }
  return sessions.get(sid);
}
async function tokenRequest(params) {
  const r = await fetch(meta.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
  if (!r.ok) throw new Error('Token request failed: ' + r.status + ' ' + await r.text());
  return r.json();
}
function store(s, t) {
  s.token = t.access_token; if (t.refresh_token) s.refresh = t.refresh_token;
  s.expires = Date.now() + (t.expires_in || 3600) * 1000 - 30000;
}
async function validToken(s) {
  if (s.token && s.expires > Date.now()) return s.token;
  if (s.refresh) { try { store(s, await tokenRequest({ grant_type: 'refresh_token', refresh_token: s.refresh, client_id: clientId })); return s.token; } catch { /* fall through */ } }
  return null;
}
const readBody = req => new Promise(ok => { let b = ''; req.on('data', c => b += c); req.on('end', () => ok(b)); });

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/auth/status') {
    const s = session(req, res, false);
    return json(res, 200, { oauthConfigured: true, connected: !!(s && await validToken(s)) });
  }

  if (url.pathname === '/auth/login') {
    await discover();
    const s = session(req, res, true);
    s.verifier = b64u(crypto.randomBytes(32)); s.state = b64u(crypto.randomBytes(16));
    const u = new URL(meta.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: REDIRECT_URI, scope: SCOPE, resource: MCP_URL,
      state: s.state, code_challenge: b64u(crypto.createHash('sha256').update(s.verifier).digest()), code_challenge_method: 'S256',
    }).toString();
    res.writeHead(302, { Location: u.toString() }); return res.end();
  }

  if (url.pathname === '/auth/callback') {
    const s = session(req, res, false);
    if (!s || !s.state || url.searchParams.get('state') !== s.state) return json(res, 400, { error: 'Bad OAuth state' });
    await discover();
    store(s, await tokenRequest({ grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: REDIRECT_URI,
      client_id: clientId, code_verifier: s.verifier, resource: MCP_URL }));
    delete s.verifier; delete s.state;
    res.writeHead(302, { Location: '/' }); return res.end();
  }

  if (url.pathname === '/auth/logout') {
    const s = session(req, res, false); if (s) { delete s.token; delete s.refresh; delete s.expires; }
    return json(res, 200, { ok: true });
  }

  // POST /mcp  – forwards one JSON-RPC message to the Meteomatics MCP server with the session's token.
  if (url.pathname === '/mcp' && req.method === 'POST') {
    const s = session(req, res, false), token = s && await validToken(s);
    if (!token) return json(res, 401, { error: 'Not connected to Meteomatics' });
    const r = await fetch(MCP_URL, { method: 'POST', body: await readBody(req),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` } });
    let text = await r.text();
    if ((r.headers.get('content-type') || '').includes('text/event-stream'))   // unwrap SSE -> last data: line
      text = text.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).pop() || '{}';
    res.writeHead(r.status, { 'Content-Type': 'application/json' }); return res.end(text);
  }

  let p = path.normalize(path.join(WEB, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!p.startsWith(WEB) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
}

http.createServer((req, res) => handle(req, res).catch(e => { console.error(e); json(res, 500, { error: String(e.message || e) }); }))
  .listen(PORT, () => console.log(`Outlook map on http://localhost:${PORT}  (OAuth via ${MCP_BASE})`));
