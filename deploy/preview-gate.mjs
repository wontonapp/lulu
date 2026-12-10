#!/usr/bin/env node
// Preview gate for Atelier task artifacts.
//
// Two URL prefixes, same shape: /p/<pageId>/<grant>/<path> (owner) and
// /s/<shareToken>/<grant>/<path> (share link).
// grant = <exp>.<base64url HMAC>.<user>[.<base64url origin list>]
// The MAC covers "grant\n" + taskId + "\n" + user + "\n" + exp + "\n" + the
// origin encoding. The grant sits in the path so relative subresources carry
// it without a cookie; it names the task, viewer and expiry. `<path>` is
// served relative to the task's preview root. GET/HEAD only.
//
// Every script-capable response carries a sandbox CSP without
// allow-same-origin, so each published page gets its own opaque origin: no gate
// cookies, no shared localStorage, no access to another task. Web Storage is
// replaced by an in-memory shim and outbound fetches are limited to the CDN
// allowlist plus the origins the grant allows (deploy/preview-cdn.mjs).
//
// Serving per request: the `archive:<dir>` map entry for the task, or the
// `host:port[/prefix]` upstream when one is mapped; 404 otherwise. Preview
// roots are checked for traversal both lexically and via realpath.
import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';
import { createReadStream, readFileSync } from 'node:fs';
import { stat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

import { previewCsp } from './preview-cdn.mjs';

const int = (v, d) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : d);
const projectRoot = path.resolve(import.meta.dirname, '..');

// The app entries and their preview origins, the same list the edge CSP and
// the API use; env overrides stay for simulations. Public entries drop away
// on a local-only box (PUBLIC_ENABLED=0), exactly like in the generated CSP.
const publicEnabled = process.env.PUBLIC_ENABLED !== '0';
const originsFile = path.resolve(process.env.PREVIEW_ORIGINS_FILE ?? path.join(projectRoot, 'deploy', 'preview-sources.json'));
const origins = JSON.parse(readFileSync(originsFile, 'utf8'));
const appEntries = origins.parents
  .filter((entry) => publicEnabled || entry.public !== true)
  .map((entry) => ({ parent: new URL(entry.parent), preview: new URL(entry.preview) }));
const patterns = publicEnabled ? origins.patterns : [];
const previewHosts = [
  ...appEntries.map((entry) => entry.preview.hostname),
  ...patterns.map((entry) => new URL(entry.preview).hostname),
];
if (publicEnabled && process.env.DIRECT_PREVIEW_HOST) previewHosts.push(process.env.DIRECT_PREVIEW_HOST.replace(/:\d+$/, ''));

const CFG = {
  hosts: (process.env.GATE_HOSTS ?? '127.0.0.1').split(',').map((h) => h.trim()).filter(Boolean),
  port: int(process.env.GATE_PORT, 3_024),
  publicHost: process.env.GATE_PUBLIC_HOST ?? '0.0.0.0',
  publicPort: int(process.env.GATE_PUBLIC_PORT, 3_024),
  // Hosts that may serve a preview path.
  pathHosts: (process.env.GATE_PATH_HOSTS ?? appEntries.flatMap((entry) => [entry.parent.hostname]).concat(previewHosts).join(','))
    .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
  // Parent pages allowed to frame a preview.
  frameAncestors: (process.env.GATE_FRAME_ANCESTORS ?? appEntries.map((entry) => entry.parent.origin).join(' '))
    .split(/\s+/).filter(Boolean),
  root: path.resolve(process.env.ARTIFACT_ROOT ?? path.join(projectRoot, 'data', 'artifacts')),
  mapFile: path.resolve(process.env.PREVIEW_MAP ?? path.join(projectRoot, 'data', 'previews.json')),
  keyFile: path.resolve(process.env.PREVIEW_SECRET_FILE ?? path.join(projectRoot, 'secrets', 'preview.key')),
  pickFile: path.resolve(process.env.GATE_PICK_FILE ?? path.join(projectRoot, 'deploy', 'claude', 'pick.js')),
  claudeFile: path.resolve(process.env.GATE_CLAUDE_FILE ?? path.join(projectRoot, 'deploy', 'claude', 'claude.js')),
  blobRoot: path.resolve(process.env.ARTIFACT_BLOB_ROOT ?? path.join(process.env.ARTIFACT_ROOT ?? path.join(projectRoot, 'data', 'artifacts'), 'blobs')),
  ttl: int(process.env.PREVIEW_TTL, 3600),
  clockSkew: int(process.env.PREVIEW_CLOCK_SKEW, 60),
  upstreamTimeout: int(process.env.PREVIEW_UPSTREAM_TIMEOUT_MS, 10_000),
};

const PICK_PATH = '/__zing/pick.js';
const CLAUDE_PATH = '/__claude.js';
const PICK_TAG = `<script src="${PICK_PATH}" defer data-parents="`;
const HTML_CAP = 16 * 1024 * 1024;
const parentsAttr = () => CFG.frameAncestors.join(' ').replaceAll('&', '&amp;').replaceAll('"', '&quot;');

// Opaque origins throw on Web Storage; pages that keep settings there must not
// go blank. Real storage wins when it works (the app's own srcdoc frames get
// the same shim from html-frame.tsx).
const STORAGE_SHIM = `<script>(function(){try{window.localStorage.length}catch(e){var mk=function(){var m=new Map();return{getItem:function(k){return m.has(String(k))?m.get(String(k)):null},setItem:function(k,v){m.set(String(k),String(v))},removeItem:function(k){m.delete(String(k))},clear:function(){m.clear()},key:function(i){return Array.from(m.keys())[i]||null},get length(){return m.size}}};try{Object.defineProperty(window,'localStorage',{value:mk(),configurable:true});Object.defineProperty(window,'sessionStorage',{value:mk(),configurable:true})}catch(e2){}}})()</script>`;

/** Injects the storage shim, picker and page runtime; oversized documents stay untouched. */
function injectScripts(html) {
  const tags = `${STORAGE_SHIM}${PICK_TAG}${parentsAttr()}"></script><script src="${CLAUDE_PATH}"></script>`;
  if (html.length > HTML_CAP) return html;
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (head) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + tags + html.slice(at);
  }
  return tags + html;
}

function decodeBody(buffer, encoding) {
  const name = String(encoding ?? '').trim().toLowerCase();
  try {
    if (name === 'gzip' || name === 'x-gzip') return gunzipSync(buffer);
    if (name === 'deflate') return inflateSync(buffer);
    if (name === 'br') return brotliDecompressSync(buffer);
  } catch {
    return buffer;
  }
  return buffer;
}
// Task ids are DNS-label safe and also name artifact directories.
const TASK_ID_SRC = '[a-z0-9][a-z0-9_-]{0,63}';
const TASK_ID_RE = new RegExp(`^${TASK_ID_SRC}$`);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
  '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.zip': 'application/zip',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
};
// Every document gets an opaque origin, including binary/error/redirect responses.
const FRAME_CSP = `sandbox; default-src 'none'; frame-ancestors ${CFG.frameAncestors.join(' ')}`;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  // Pages are opaque origins; their own fetches of page files and assets carry `origin: null`.
  'Access-Control-Allow-Origin': '*',
};
// Scriptable documents get the usable preview policy; every other document
// still gets the opaque-origin sandbox above.
const SCRIPTABLE = new Set(['text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/xml', 'text/xml']);
const scriptable = (type) => SCRIPTABLE.has(type.split(';')[0].trim().toLowerCase());
const cspFor = (type, origins) => (scriptable(type) ? previewCsp(CFG.frameAncestors, origins) : FRAME_CSP);

let secret = '';
async function loadSecret() {
  const inline = process.env.PREVIEW_SECRET;
  secret = (inline ?? await readFile(CFG.keyFile, 'utf8')).trim();
  if (secret.length < 16) throw new Error(`preview secret too short (${CFG.keyFile})`);
}

function hmac(data) {
  return createHmac('sha256', secret).update(data).digest('base64url');
}

function grantFor(taskId, user, exp, encoded = '') {
  return hmac(`grant\n${taskId}\n${user}\n${exp}\n${encoded}`);
}

const COOKIE_USER = /^[\w.-]{1,64}$/;

function equal(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// Decode, collapse duplicate slashes, resolve "." and "..", keep a leading "/".
// Underflowing ".." (e.g. "/../etc") yields 403.
function normalizePath(raw) {
  if (!raw.startsWith('/')) return { error: 400 };
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return { error: 400 };
  }
  if (decoded.includes('\0')) return { error: 400 };
  const out = [];
  for (const seg of decoded.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return { error: 403 };
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return { path: `/${out.join('/')}`, trailingSlash: decoded.endsWith('/') };
}

let mapCache = { mtimeMs: 0, entries: new Map() };
async function targetFor(taskId) {
  let st;
  try {
    st = await stat(CFG.mapFile);
  } catch {
    return null;
  }
  if (st.mtimeMs !== mapCache.mtimeMs) {
    try {
      const parsed = JSON.parse(await readFile(CFG.mapFile, 'utf8'));
      const entries = new Map();
      for (const [id, v] of Object.entries(parsed)) {
        const spec = typeof v === 'string' ? { upstream: v } : v;
        if (typeof spec?.upstream !== 'string') continue;
        if (spec.upstream.startsWith('archive:')) {
          entries.set(id, { dir: path.resolve(spec.upstream.slice('archive:'.length)) });
          continue;
        }
        const m = /^([\w.\-[\]:]+):(\d{1,5})(\/[\w./\-]*)?$/.exec(spec.upstream);
        if (m) entries.set(id, { host: m[1], port: Number(m[2]), prefix: m[3] ?? '' });
      }
      mapCache = { mtimeMs: st.mtimeMs, entries };
    } catch (err) {
      log({ level: 'warn', msg: `map unreadable: ${err.message}` });
      mapCache = { mtimeMs: st.mtimeMs, entries: mapCache.entries };
    }
  }
  return mapCache.entries.get(taskId) ?? null;
}

function send(res, status, body, extra = {}) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': FRAME_CSP,
    'Cache-Control': 'no-store',
    'Content-Type': 'text/plain; charset=utf-8',
    ...extra,
  });
  res.end(body);
}

// Every response carries the decision that produced it, for logs and smoke tests.
function deny(res, status, via, body, extra) {
  res.setHeader('X-Preview-Via', via);
  return send(res, status, body, extra);
}
async function serveUpstream(req, res, target, normPath, search, origins) {
  const up = http.request(
    {
      host: target.host,
      port: target.port,
      method: req.method,
      path: `${target.prefix}${normPath}${search}`,
      headers: {
        host: `${target.host}:${target.port}`,
        accept: req.headers.accept ?? '*/*',
        'accept-language': req.headers['accept-language'] ?? 'en',
        'user-agent': req.headers['user-agent'] ?? 'atelier-preview-gate',
        'accept-encoding': 'identity',
        ...(req.headers.range ? { range: req.headers.range } : {}),
      },
      timeout: CFG.upstreamTimeout,
    },
    (upRes) => {
      const headers = {};
      for (const [k, v] of Object.entries(upRes.headers)) {
        if ([
          'connection', 'transfer-encoding', 'keep-alive', 'content-security-policy', 'x-frame-options',
          'set-cookie', 'x-preview-cookie', 'access-control-allow-credentials',
          'x-content-type-options', 'referrer-policy', 'access-control-allow-origin',
        ].includes(k)) continue;
        headers[k] = v;
      }
      // Upstream may only add headers; the gate's values win and never duplicate.
      Object.assign(headers, SECURITY_HEADERS);
      const type = String(upRes.headers['content-type'] ?? '');
      headers['Content-Security-Policy'] = cspFor(type, origins);
      const isHtml = type.toLowerCase().includes('text/html');
      if (!isHtml || req.method === 'HEAD' || (upRes.statusCode ?? 0) !== 200) {
        res.writeHead(upRes.statusCode ?? 502, headers);
        if (req.method === 'HEAD') {
          upRes.resume();
          res.end();
          return;
        }
        upRes.pipe(res);
        return;
      }
      // HTML is buffered just long enough to inject the picker. Streams that
      // blow past the cap are forwarded untouched.
      const chunks = [];
      let total = 0;
      let overflow = false;
      upRes.on('data', (chunk) => {
        if (overflow) return;
        total += chunk.length;
        if (total > HTML_CAP) {
          // Too large to inject: flush what we buffered, then stream the rest.
          overflow = true;
          res.writeHead(upRes.statusCode ?? 200, headers);
          res.write(Buffer.concat(chunks));
          chunks.length = 0;
          upRes.pipe(res);
          return;
        }
        chunks.push(chunk);
      });
      upRes.on('end', () => {
        if (overflow) return;
        const decoded = decodeBody(Buffer.concat(chunks), upRes.headers['content-encoding']);
        const html = injectScripts(decoded.toString('utf8'));
        const body = Buffer.from(html, 'utf8');
        headers['content-type'] = type;
        headers['content-length'] = body.length;
        delete headers['content-encoding'];
        headers['x-preview-pick'] = '1';
        res.writeHead(upRes.statusCode ?? 200, headers);
        res.end(body);
      });
      upRes.on('error', () => {
        if (!res.headersSent) send(res, 502, 'preview upstream stream failed\n');
        else res.destroy();
      });
    },
  );
  up.on('timeout', () => up.destroy(new Error('upstream timeout')));
  up.on('error', (err) => {
    log({ level: 'warn', msg: `upstream ${target.host}:${target.port} failed: ${err.message}` });
    if (!res.headersSent) send(res, 502, 'preview upstream unavailable\n');
    else res.destroy();
  });
  up.end();
}

async function serveDisk(req, res, taskId, root, normPath, origins) {
  const baseReal = await realpath(root).catch(() => null);
  if (!baseReal) return send(res, 404, 'no preview for this task\n');

  const lexical = path.resolve(root, `.${normPath}`);
  if (lexical !== root && !lexical.startsWith(root + path.sep)) return send(res, 403, 'traversal\n');

  let target = lexical;
  let discarded = false;
  let st = await stat(target).catch(() => null);
  if (st?.isDirectory()) {
    target = path.join(target, 'index.html');
    st = await stat(target).catch(() => null);
    discarded = true;
  }
  // SPA fallback: extensionless misses render index.html.
  if (!st && !path.extname(normPath)) {
    target = path.join(baseReal, 'index.html');
    st = await stat(target).catch(() => null);
    discarded = true;
  }
  if (!st?.isFile()) return send(res, 404, 'not found\n');

  const real = await realpath(target).catch(() => null);
  if (!real || (real !== baseReal && !real.startsWith(baseReal + path.sep))) {
    return send(res, 403, 'traversal\n');
  }

  const ext = path.extname(real).toLowerCase();
  const type = MIME[ext] ?? 'application/octet-stream';
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': cspFor(type, origins),
    'Content-Type': type,
    'Content-Length': st.size,
    'Cache-Control': type.startsWith('text/html')
      ? 'private, max-age=0, must-revalidate'
      : 'private, max-age=300',
    'Last-Modified': st.mtime.toUTCString(),
  };
  if (discarded) headers['X-Preview-Index'] = '1';
  if (type.startsWith('text/html') && req.method !== 'HEAD' && st.size <= HTML_CAP) {
    const html = injectScripts((await readFile(real)).toString('utf8'));
    const body = Buffer.from(html, 'utf8');
    headers['Content-Length'] = body.length;
    headers['X-Preview-Pick'] = '1';
    res.writeHead(200, headers);
    return res.end(body);
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  createReadStream(real).on('error', () => res.destroy()).pipe(res);
}

/** `/_blob/<id>`: a page asset, served from the content-addressed store beside the task archives. */
async function serveBlob(req, res, id) {
  if (!/^[a-f0-9]{32}$/.test(id)) return deny(res, 404, 'blob', 'no such asset\n');
  const file = path.join(CFG.blobRoot, id.slice(0, 2), id);
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return deny(res, 404, 'blob', 'no such asset\n');
  const meta = await readFile(`${file}.json`, 'utf8').then((raw) => JSON.parse(raw)).catch(() => null);
  const type = typeof meta?.type === 'string' ? meta.type : 'application/octet-stream';
  const headers = {
    ...SECURITY_HEADERS,
    // An asset is shown through <img>/url(), never run: no scripts even for SVG.
    'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
    'Content-Type': type,
    'Content-Length': st.size,
    'Cache-Control': 'private, max-age=300',
    'Last-Modified': st.mtime.toUTCString(),
  };
  if (typeof meta?.name === 'string') headers['Content-Disposition'] = `inline; filename*=UTF-8''${encodeURIComponent(meta.name)}`;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

function log(entry) {
  process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), ...entry })}\n`);
}

async function handle(req, res) {
  const fullHost = (req.headers.host ?? '').toLowerCase();
  const host = fullHost.replace(/:\d+$/, '');

  try {
    if (host === '127.0.0.1' || host === 'localhost') {
      if (req.url === '/__health') {
        return deny(res, 200, 'health', JSON.stringify({ ok: true, ttl: CFG.ttl }), {
          'Content-Type': 'application/json',
        });
      }
    }

    if (req.url === PICK_PATH || req.url === CLAUDE_PATH) {
      const file = req.url === PICK_PATH ? CFG.pickFile : CFG.claudeFile;
      const body = await readFile(file).catch(() => null);
      if (!body) return deny(res, 404, req.url === PICK_PATH ? 'pick' : 'claude', 'script missing\n');
      return send(res, 200, body, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'public, max-age=300',
        'Access-Control-Allow-Origin': '*',
      });
    }

    const blob = /^\/_blob\/([^/]+)$/.exec(new URL(req.url ?? '/', 'http://preview.invalid').pathname);
    if (blob) {
      if (!CFG.pathHosts.includes(host)) return deny(res, 404, 'host', 'unknown preview host\n');
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 405, 'method', 'method not allowed\n', { Allow: 'GET, HEAD' });
      return serveBlob(req, res, blob[1]);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return deny(res, 405, 'method', 'method not allowed\n', { Allow: 'GET, HEAD' });
    }

    if (!CFG.pathHosts.includes(host)) return deny(res, 404, 'host', 'unknown preview host\n');
    const url = new URL(req.url ?? '/', 'http://preview.invalid');
    // Split off task and grant on the raw path, then resolve ".." only in the
    // file part: otherwise a traversal could eat the grant segment.
    const match = /^\/(?:p|s)\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (!match || !TASK_ID_RE.test(match[1])) return deny(res, 404, 'host', 'not a preview url\n');
    const taskId = match[1];
    const grant = match[2];
    const norm = normalizePath(match[3] ?? '/');
    if (norm.error) return deny(res, norm.error, 'path', norm.error === 403 ? 'traversal\n' : 'bad path\n');
    const normPath = norm.path === '/' ? '/' : norm.path;
    const search = url.search;

    const now = Math.floor(Date.now() / 1000);
    const [expStr, mac, user, encoded = ''] = grant.split('.');
    if (!expStr || !mac || !user || !/^\d{1,12}$/.test(expStr) || !COOKIE_USER.test(user)) {
      return deny(res, 401, 'unsigned', 'signed url required\n');
    }
    const exp = Number(expStr);
    if (exp <= now) return deny(res, 403, 'expired', 'link expired\n');
    if (exp > now + CFG.ttl + CFG.clockSkew) return deny(res, 403, 'exp-too-far', 'exp beyond ttl\n');
    let origins = [];
    if (encoded !== '') {
      try {
        const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
        if (Array.isArray(parsed)) origins = parsed.filter((origin) => typeof origin === 'string' && /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin)).slice(0, 10);
      } catch {
        origins = [];
      }
    }
    if (!equal(mac, grantFor(taskId, user, exp, encoded))) {
      return deny(res, 403, 'forged', 'bad signature\n');
    }

    const target = await targetFor(taskId);
    if (target?.host) {
      res.setHeader('X-Preview-Via', 'upstream');
      return await serveUpstream(req, res, target, normPath, search, origins);
    }
    res.setHeader('X-Preview-Via', 'disk');
    return await serveDisk(req, res, taskId, target?.dir ?? path.join(CFG.root, taskId, 'public'), normPath, origins);
  } catch (err) {
    log({ level: 'error', host, msg: err.stack ?? String(err) });
    if (!res.headersSent) send(res, 500, 'internal error\n');
    else res.destroy();
  }
}

function bind(host, port) {
  const server = http.createServer((req, res) => {
    const originalWriteHead = res.writeHead;
    res.writeHead = function (status, headers) {
      res.on('finish', () => {
        log({
          host: (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, ''),
          method: req.method, path: req.url, status: res.statusCode,
          via: res.getHeader('x-preview-via') ?? null, bytes: res.getHeader('content-length') ?? null,
        });
      });
      return originalWriteHead.call(this, status, headers);
    };
    handle(req, res).catch((err) => {
      log({ level: 'error', msg: err.stack ?? String(err) });
      if (!res.headersSent) send(res, 500, 'internal error\n');
      else res.destroy();
    });
  });
  server.listen(port, host, () => {
    log({ level: 'info', msg: `listening on ${host}:${server.address().port}` });
  });
  server.on('error', (err) => {
    if (port === CFG.publicPort && host === CFG.publicHost) {
      log({ level: 'warn', msg: `public listener ${host}:${port} unavailable: ${err.message}` });
      return;
    }
    log({ level: 'error', msg: `listener ${host}:${port} failed: ${err.message}` });
    process.exitCode = 1;
  });
  return server;
}

await loadSecret();
process.on('SIGHUP', () => {
  loadSecret()
    .then(() => log({ level: 'info', msg: 'secret reloaded' }))
    .catch((err) => log({ level: 'error', msg: `reload failed: ${err.message}` }));
});

if (CFG.publicPort === CFG.port) {
  bind(CFG.publicHost, CFG.publicPort);
} else {
  for (const host of CFG.hosts) bind(host, CFG.port);
  if (CFG.publicPort > 0) bind(CFG.publicHost, CFG.publicPort);
}
