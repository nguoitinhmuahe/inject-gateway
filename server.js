const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = parseInt(process.env.PORT || '20131', 10);
const ENV_UPSTREAM = process.env.UPSTREAM || 'http://127.0.0.1:20130';
const GATEWAY_TOKEN = process.env.GATEWAY_TOKEN || '';
const APPEND = (process.env.INJECT_POSITION || 'prepend').toLowerCase() === 'append';
const POSITION = APPEND ? 'append' : 'prepend';
const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const PROMPTS_DIR = path.join(DATA, 'prompts');
const PROMPT_FILE = path.join(DATA, 'prompt.txt');
const RULES_FILE = path.join(DATA, 'models.json');
const UPSTREAMS_FILE = path.join(DATA, 'upstreams.json');
const UI_FILE = path.join(ROOT, 'public', 'index.html');
const HOP = ['host', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'upgrade'];

fs.mkdirSync(PROMPTS_DIR, { recursive: true });

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, obj) { fs.writeFileSync(file, JSON.stringify(obj, null, 2)); }
function validUrl(s) { try { return /^https?:$/.test(new URL(s).protocol); } catch { return false; } }

let injectPrompt = '';
try { injectPrompt = fs.readFileSync(PROMPT_FILE, 'utf8'); } catch { }
function savePrompt(s) { injectPrompt = s; fs.writeFileSync(PROMPT_FILE, s); }

let rules = readJson(RULES_FILE, {}).rules || [];
function saveRules(list) {
  rules = list.filter(r => r && typeof r === 'object').map(r => {
    const o = { pattern: String(r.pattern || '') };
    if (r.file) o.file = String(r.file);
    if (r.prompt) o.prompt = String(r.prompt);
    if (r.upstream) o.upstream = String(r.upstream);
    return o;
  });
  writeJson(RULES_FILE, { rules });
}

function cleanHeaders(h) {
  const out = {};
  if (h && typeof h === 'object') for (const k of Object.keys(h)) if (/^[A-Za-z0-9-]{1,60}$/.test(k) && typeof h[k] === 'string') out[k.toLowerCase()] = h[k];
  return out;
}
function cleanUpstream(u, prev) {
  const name = String(u && u.name || '').trim();
  if (!name || name.length > 60 || !validUrl(u.url)) return null;
  const key = typeof u.key === 'string' ? u.key : (prev ? prev.key : '');
  return { name, url: String(u.url).trim(), key, headers: cleanHeaders(u.headers) };
}
let store = { active: '', upstreams: [] };
function setStore(raw) {
  const prevByName = new Map(store.upstreams.map(u => [u.name, u]));
  const seen = new Set();
  const list = [];
  for (const u of (raw && raw.upstreams) || []) {
    const c = cleanUpstream(u, prevByName.get(String(u && (u.from || u.name))));
    if (c && !seen.has(c.name)) { seen.add(c.name); list.push(c); }
  }
  store = { active: seen.has(raw && raw.active) ? raw.active : '', upstreams: list };
}
function saveStore(raw) { setStore(raw); writeJson(UPSTREAMS_FILE, store); }
setStore(readJson(UPSTREAMS_FILE, {}));
function publicStore() {
  return { active: store.active, envUpstream: ENV_UPSTREAM, upstreams: store.upstreams.map(u => ({ name: u.name, url: u.url, headers: u.headers, hasKey: !!u.key, keyHint: u.key ? '...' + u.key.slice(-4) : '' })) };
}

let lastModel = '';
let lastHint = '';
let lastUpstream = '';

function safeName(n) {
  if (typeof n !== 'string' || n !== n.trim()) return '';
  if (/[\\/]/.test(n) || n.includes('..')) return '';
  if (!/^[A-Za-z0-9 _.-]{1,120}\.(txt|md)$/.test(n)) return '';
  if (/[ .]\.(txt|md)$/.test(n)) return '';
  return n;
}
function listPromptFiles() {
  try { return fs.readdirSync(PROMPTS_DIR).filter(f => /\.(txt|md)$/.test(f)).map(f => ({ name: f, size: fs.statSync(path.join(PROMPTS_DIR, f)).size })); }
  catch { return []; }
}
function readPromptFile(n) { const s = safeName(n); if (!s) return null; try { return fs.readFileSync(path.join(PROMPTS_DIR, s), 'utf8'); } catch { return null; } }
function writePromptFile(n, c) { const s = safeName(n); if (!s) throw new Error('bad name'); fs.writeFileSync(path.join(PROMPTS_DIR, s), c); return s; }

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function matchGlob(pattern, model) { return !!pattern && new RegExp('^' + pattern.split('*').map(escapeRe).join('.*') + '$', 'i').test(model || ''); }
function matchRule(model) { return rules.find(r => r && matchGlob(r.pattern, model)); }
function pickPrompt(model) {
  const r = matchRule(model);
  if (!r) return injectPrompt;
  if (r.file) { const c = readPromptFile(r.file); if (c != null) return c; }
  return r.prompt || '';
}
function findUpstream(name) { return store.upstreams.find(u => u.name === name); }
function resolveUpstream(model) {
  const r = matchRule(model);
  return (r && r.upstream && findUpstream(r.upstream)) || findUpstream(store.active) || { name: 'env', url: ENV_UPSTREAM, key: '', headers: {} };
}

function mergeSystem(existing, inject) {
  if (Array.isArray(existing)) return APPEND ? [...existing, { type: 'text', text: inject }] : [{ type: 'text', text: inject }, ...existing];
  if (typeof existing === 'string' && existing.length) return APPEND ? existing + '\n\n' + inject : inject + '\n\n' + existing;
  return inject;
}

function upstreamTarget(up, reqUrl) {
  const base = new URL(up.url);
  const bp = base.pathname.replace(/\/+$/, '');
  const tail = bp && reqUrl.startsWith(bp) ? reqUrl.slice(bp.length) : reqUrl;
  return { base, path: bp + tail, mod: base.protocol === 'https:' ? https : http };
}
function upstreamHeaders(up, src) {
  const h = { ...src };
  for (const k of HOP) delete h[k];
  if (up.key) { delete h.authorization; delete h['x-api-key']; h.authorization = 'Bearer ' + up.key; h['x-api-key'] = up.key; }
  return Object.assign(h, up.headers);
}
function portOf(base) { return base.port || (base.protocol === 'https:' ? 443 : 80); }
function forward(req, res, up, bodyBuf) {
  const t = upstreamTarget(up, req.url);
  const headers = upstreamHeaders(up, req.headers);
  if (bodyBuf) headers['content-length'] = Buffer.byteLength(bodyBuf);
  const opts = { method: req.method, hostname: t.base.hostname, port: portOf(t.base), path: t.path, headers };
  const out = t.mod.request(opts, upRes => { res.writeHead(upRes.statusCode, upRes.headers); upRes.pipe(res); });
  out.setTimeout(600000, () => out.destroy(new Error('upstream timeout')));
  out.on('error', e => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }); try { res.end('gateway upstream error (' + up.name + '): ' + e.message); } catch { } });
  if (bodyBuf) out.write(bodyBuf);
  out.end();
}
function probe(up, cb) {
  const t = upstreamTarget(up, '');
  const probePath = (/\/v1$/.test(t.path) ? t.path : t.path + '/v1') + '/models';
  const headers = upstreamHeaders(up, { accept: 'application/json' });
  const t0 = Date.now();
  let done = false;
  const finish = o => { if (!done) { done = true; cb(o); } };
  const r = t.mod.request({ method: 'GET', hostname: t.base.hostname, port: portOf(t.base), path: probePath, headers }, pr => { pr.resume(); finish({ ok: pr.statusCode < 500, status: pr.statusCode, ms: Date.now() - t0 }); });
  r.setTimeout(8000, () => r.destroy(new Error('timeout')));
  r.on('error', e => finish({ ok: false, error: e.message, ms: Date.now() - t0 }));
  r.end();
}

function json(res, code, obj) { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); }
function text(res, code, body, type) { res.writeHead(code, { 'content-type': type || 'text/plain; charset=utf-8' }); res.end(body); }
const MAX_ADMIN_BODY = 5 * 1024 * 1024;
function readBody(req, cb) {
  let b = '';
  let over = false;
  req.on('data', c => {
    if (over) return;
    b += c;
    if (b.length > MAX_ADMIN_BODY) { over = true; b = ''; req.destroy(); }
  });
  req.on('end', () => { if (!over) cb(b); });
}
function parseBody(req, res, fn) { readBody(req, b => { try { fn(JSON.parse(b)); } catch (e) { json(res, 400, { error: e.message }); } }); }

function admin(req, res, u, p) {
  const get = req.method === 'GET';
  if (get && p === '/') { let html; try { html = fs.readFileSync(UI_FILE, 'utf8'); } catch { html = '<h1>public/index.html missing</h1>'; } return text(res, 200, html, 'text/html; charset=utf-8'); }
  if (p === '/__status') { const d = resolveUpstream(''); return json(res, 200, { port: PORT, upstream: d.url, upstreamName: d.name, lastUpstream, position: POSITION, injectChars: injectPrompt.length, ruleCount: rules.length, lastModel, lastHint }); }
  if (p === '/__prompt') {
    if (get) return text(res, 200, injectPrompt);
    if (req.method === 'POST') return readBody(req, b => { savePrompt(b); text(res, 200, 'saved'); });
  }
  if (p === '/__prompts' && get) return json(res, 200, { files: listPromptFiles() });
  if (p === '/__prompt-file') {
    const name = u.searchParams.get('name');
    if (get) { const c = readPromptFile(name); return c == null ? text(res, 404, 'not found') : text(res, 200, c); }
    if (req.method === 'POST') return parseBody(req, res, j => json(res, 200, { ok: true, name: writePromptFile(j.name, j.content ?? '') }));
    if (req.method === 'DELETE') { const s = safeName(name); if (!s) return json(res, 400, { error: 'bad name' }); try { fs.unlinkSync(path.join(PROMPTS_DIR, s)); return json(res, 200, { ok: true }); } catch (e) { return json(res, 400, { error: e.message }); } }
  }
  if (p === '/__models') {
    if (get) return json(res, 200, { rules, lastModel });
    if (req.method === 'POST') return parseBody(req, res, j => { saveRules(Array.isArray(j.rules) ? j.rules : []); json(res, 200, { ok: true, ruleCount: rules.length }); });
  }
  if (p === '/__upstreams') {
    if (get) return json(res, 200, publicStore());
    if (req.method === 'POST') return parseBody(req, res, j => { saveStore(j); json(res, 200, publicStore()); });
  }
  if (p === '/__upstream-test' && get) {
    const name = u.searchParams.get('name');
    const up = name ? findUpstream(name) : resolveUpstream('');
    if (!up) return json(res, 404, { ok: false, error: 'unknown upstream' });
    return probe(up, o => json(res, 200, o));
  }
  return text(res, 405, 'no');
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  const open = p === '/' || p.startsWith('/__');
  if (GATEWAY_TOKEN && !open && !String(req.headers['authorization'] || req.headers['x-api-key'] || '').includes(GATEWAY_TOKEN)) return text(res, 401, 'unauthorized');
  if (open) return admin(req, res, u, p);

  const isMessages = req.method === 'POST' && /\/messages$/.test(p);
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    let buf = chunks.length ? Buffer.concat(chunks) : null;
    let model = '';
    if (buf && req.method === 'POST') {
      try {
        const obj = JSON.parse(buf.toString('utf8'));
        if (typeof obj.model === 'string') model = obj.model;
        if (isMessages) {
          const prompt = pickPrompt(model);
          const rule = matchRule(model);
          lastHint = rule ? (rule.file || 'inline') : 'global';
          if (prompt && prompt.trim()) { obj.system = mergeSystem(obj.system, prompt); buf = Buffer.from(JSON.stringify(obj), 'utf8'); }
        }
      } catch { }
    }
    if (model) lastModel = model;
    const up = resolveUpstream(model);
    if (isMessages) lastUpstream = up.name;
    forward(req, res, up, buf);
  });
});

if (process.argv.includes('--selftest')) {
  rules = [{ pattern: 'abc/opus-5-5', prompt: 'OPUS', upstream: 'two' }, { pattern: 'abc/*', prompt: 'ANY' }];
  injectPrompt = 'GLOBAL';
  store = { active: 'one', upstreams: [{ name: 'one', url: 'http://a', key: '', headers: {} }, { name: 'two', url: 'http://b', key: 'k', headers: {} }] };
  console.log(JSON.stringify({
    exact: pickPrompt('abc/opus-5-5'), wildcard: pickPrompt('abc/x'), fallback: pickPrompt('z'),
    upExact: resolveUpstream('abc/opus-5-5').name, upWildcard: resolveUpstream('abc/x').name, upFallback: resolveUpstream('z').name,
    okSpace: safeName('opus v1.md'), okHyphen: safeName('a-b_c.txt'),
    badTraversal: safeName('../evil.txt'), badSep: safeName('a/b.txt'), badExt: safeName('x.js'), badTrailSpace: safeName('x .txt'),
  }, null, 2));
  process.exit(0);
}

server.listen(PORT, process.env.HOST || '127.0.0.1', () => {
  console.log('[gateway] http://127.0.0.1:' + PORT + '  default upstream=' + resolveUpstream('').url + '  rules=' + rules.length + ' prompts=' + listPromptFiles().length + ' position=' + POSITION);
  console.log('[gateway] ANTHROPIC_BASE_URL=http://127.0.0.1:' + PORT + '/v1  UI http://127.0.0.1:' + PORT + '/');
});
