#!/usr/bin/env node
// End-to-end checks for the preview gate: path grants, sandbox CSP, framing,
// traversal, fallback and upstream precedence. Runs a throwaway gate on a
// random loopback port.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SECRET = 'selftest-secret-0123456789abcdef';
const gate = new URL('./preview-gate.mjs', import.meta.url).pathname;
const now = () => Math.floor(Date.now() / 1000);
const encodeOrigins = (origins) => (origins.length > 0 ? Buffer.from(JSON.stringify(origins)).toString('base64url') : '');
const grantFor = (task, exp, user = 'u1', origins = []) => {
  const encoded = encodeOrigins(origins);
  const mac = createHmac('sha256', SECRET).update(`grant\n${task}\n${user}\n${exp}\n${encoded}`).digest('base64url');
  return `${exp}.${mac}.${user}${encoded ? `.${encoded}` : ''}`;
};
const urlFor = (task, exp, file = '/index.html', user = 'u1', origins = []) =>
  `/p/${task}/${grantFor(task, exp, user, origins)}${file}`;
const cdn = (await import('./preview-cdn.mjs')).PREVIEW_CDN;

const root = await mkdtemp(path.join(tmpdir(), 'gate-'));
const pub = path.join(root, 'run-1', 'public');
await mkdir(path.join(pub, 'deep'), { recursive: true });
await writeFile(path.join(pub, 'index.html'), '<html><head><title>preview</title></head><body><h1>preview</h1></body></html>');
await writeFile(path.join(pub, 'app.js'), 'console.log(1)');
await writeFile(path.join(pub, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
const mapFile = path.join(root, 'previews.json');
await writeFile(mapFile, '{}');
await symlink('/etc/passwd', path.join(pub, 'outside.txt'));
const blobId = 'a'.repeat(32);
await mkdir(path.join(root, 'blobs', 'aa'), { recursive: true });
await writeFile(path.join(root, 'blobs', 'aa', blobId), 'blob-body');
await writeFile(path.join(root, 'blobs', 'aa', `${blobId}.json`), JSON.stringify({ type: 'image/png', name: '图.png' }));
const svgBlob = 'c'.repeat(32);
await mkdir(path.join(root, 'blobs', 'cc'), { recursive: true });
await writeFile(path.join(root, 'blobs', 'cc', svgBlob), await readFile(new URL('./claude/test-page.html', import.meta.url)));
await writeFile(path.join(root, 'blobs', 'cc', `${svgBlob}.json`), JSON.stringify({ type: 'image/svg+xml', name: 'a.svg' }));

// Fake sandbox preview port for the upstream-priority case.
const upstream = http.createServer((req, res) => {
  res.writeHead(200, {
    'content-type': 'text/plain',
    'set-cookie': 'preview_owned=1; Path=/',
  });
  res.end(`upstream ${req.url}`);
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const upstreamPort = upstream.address().port;

const child = spawn(process.execPath, [gate], {
  env: {
    ...process.env,
    GATE_HOSTS: '127.0.0.1',
    GATE_PORT: '0',
    GATE_PUBLIC_PORT: '0',
    GATE_PUBLIC_HOST: '127.0.0.1',
    GATE_PATH_HOSTS: '127.0.0.1,localhost,atelier.local,lan.page.atelier.test',
    ARTIFACT_ROOT: root,
    PREVIEW_MAP: mapFile,
    PREVIEW_SECRET: SECRET,
    PREVIEW_TTL: '3600',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const port = await new Promise((resolve, reject) => {
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    const m = /listening on 127\.0\.0\.1:(\d+)/.exec(buf);
    if (m) resolve(Number(m[1]));
  });
  child.on('exit', (code) => reject(new Error(`gate exited ${code}`)));
  setTimeout(() => reject(new Error('gate did not start')), 10_000);
});

// undici's fetch overwrites the Host header, so drive the gate with node:http.
const call = (host, p, opts = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: p, method: opts.method ?? 'GET', headers: { host, ...(opts.headers ?? {}) } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: {
              get: (k) => {
                const v = res.headers[k.toLowerCase()];
                return Array.isArray(v) ? v.join(', ') : v ?? null;
              },
            },
            text: async () => Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (err) {
    console.log(`FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}
const host = '127.0.0.1:3027';
const exp = now() + 300;

try {
  await check('health on loopback', async () => {
    const res = await call('127.0.0.1', '/__health');
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(await res.text()).ok, true);
  });

  await check('unknown host 404', async () => {
    assert.equal((await call('nope.example', '/')).status, 404);
  });

  await check('href without a grant 401', async () => {
    const res = await call(host, '/p/run-1/index.html');
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('x-preview-via'), 'unsigned');
  });

  await check('valid grant serves without a redirect or cookie', async () => {
    const res = await call(host, urlFor('run-1', exp));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('set-cookie'), null);
    assert.match(await res.text(), /preview/);
  });

  await check('HTML carries the sandbox CSP without allow-same-origin', async () => {
    const res = await call(host, urlFor('run-1', exp));
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /^sandbox /);
    assert.match(csp, /frame-ancestors .*\*$/);
    assert.match(csp, /allow-scripts/);
    assert.doesNotMatch(csp, /allow-same-origin/);
    assert.match(csp, /connect-src 'self';/);
    for (const origin of cdn) assert.ok(csp.includes(origin), origin);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  });

  await check('grant origins join connect-src', async () => {
    const res = await call(host, urlFor('run-1', exp, '/index.html', 'u1', ['https://api.example.com']));
    assert.match(res.headers.get('content-security-policy') ?? '', /connect-src 'self' https:\/\/api\.example\.com/);
  });

  await check('SVG gets the sandbox CSP too', async () => {
    const res = await call(host, urlFor('run-1', exp, '/pic.svg'));
    assert.match(res.headers.get('content-security-policy') ?? '', /^sandbox /);
    assert.doesNotMatch(res.headers.get('content-security-policy') ?? '', /allow-same-origin/);
  });

  await check('share prefix /s/ uses the same grant', async () => {
    const res = await call(host, `/s/run-1/${grantFor('run-1', exp)}/index.html`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /preview/);
  });

  await check('asset also gets the sandbox CSP', async () => {
    const res = await call(host, urlFor('run-1', exp, '/app.js'));
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /^sandbox; default-src 'none'; frame-ancestors /);
    assert.doesNotMatch(csp, /allow-same-origin/);
    assert.equal(res.headers.get('content-type'), 'text/javascript; charset=utf-8');
  });

  await check('page blob is served without a grant', async () => {
    const res = await call(host, `/_blob/${blobId}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(await res.text(), 'blob-body');
    assert.match(res.headers.get('content-disposition') ?? '', /%E5%9B%BE\.png/);
  });

  await check('svg blob cannot run scripts', async () => {
    const res = await call(host, `/_blob/${svgBlob}`);
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /^sandbox/);
    assert.doesNotMatch(csp, /allow-scripts/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  });

  await check('unknown blob 404', async () => {
    assert.equal((await call(host, `/_blob/${'b'.repeat(32)}`)).status, 404);
  });

  await check('forged grant 403', async () => {
    const res = await call(host, `/p/run-1/${grantFor('run-1', exp, 'u1').replace(/.$/, 'A')}/index.html`);
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('x-preview-via'), 'forged');
  });

  await check('expired grant 403', async () => {
    const old = now() - 5;
    const res = await call(host, urlFor('run-1', old));
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('x-preview-via'), 'expired');
  });

  await check('exp beyond ttl 403', async () => {
    assert.equal((await call(host, urlFor('run-1', now() + 7200))).status, 403);
  });

  await check('grant does not open another task 403', async () => {
    const res = await call(host, `/p/run-2/${grantFor('run-1', exp)}/index.html`);
    assert.equal(res.status, 403);
  });

  await check('grant does not transfer to another viewer 403', async () => {
    const res = await call(host, `/p/run-1/${grantFor('run-1', exp, 'u1')}/index.html`);
    const tampered = res.status === 200 ? '/p/run-1/' + `${exp}.${grantFor('run-1', exp, 'u1').split('.')[1]}.u2` + '/index.html' : '';
    assert.equal((await call(host, tampered)).status, 403);
  });

  await check('grant with tampered origins 403', async () => {
    const granted = grantFor('run-1', exp, 'u1', ['https://a.example']);
    const swapped = granted.replace(/\.([^.]+)$/, `.${encodeOrigins(['https://b.example'])}`);
    assert.equal((await call(host, `/p/run-1/${swapped}/index.html`)).status, 403);
  });

  await check('spa fallback serves index for extensionless miss', async () => {
    const res = await call(host, urlFor('run-1', exp, '/deep/nested/route'));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-preview-index'), '1');
  });

  await check('missing asset 404', async () => {
    assert.equal((await call(host, urlFor('run-1', exp, '/nope.css'))).status, 404);
  });

  await check('HEAD returns headers, no body', async () => {
    const res = await call(host, urlFor('run-1', exp, '/app.js'), { method: 'HEAD' });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '');
  });

  await check('POST 405', async () => {
    const res = await call(host, urlFor('run-1', exp), { method: 'POST' });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
  });

  await check('raw dot-dot traversal 403', async () => {
    const res = await call(host, `/p/run-1/${grantFor('run-1', exp)}/%2e%2e%2f%2e%2e%2fetc%2fpasswd`);
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('x-preview-via'), 'path');
  });

  await check('symlink escaping the root 403', async () => {
    assert.equal((await call(host, urlFor('run-1', exp, '/outside.txt'))).status, 403);
  });

  await check('lan.page is a preview path host', async () => {
    const res = await call('lan.page.atelier.test', '/p/run-1/x/index.html');
    assert.equal(res.status, 401);
  });

  await check('picker carries the storage shim and parents', async () => {
    const res = await call(host, urlFor('run-1', exp));
    const body = await res.text();
    assert.ok(body.includes('localStorage'));
    assert.ok(body.includes('/__zing/pick.js'));
    assert.ok(body.indexOf('__zing/pick.js') < body.indexOf('</head>'));
  });

  await check('picker script is served', async () => {
    const res = await call('127.0.0.1', '/__zing/pick.js');
    assert.equal(res.status, 200);
    assert.match(await res.text(), /zing:picked/);
  });

  await check('upstream map takes priority over disk', async () => {
    await writeFile(mapFile, JSON.stringify({ 'run-1': `127.0.0.1:${upstreamPort}` }));
    const res = await call(host, urlFor('run-1', exp, '/index.html'));
    assert.equal(res.status, 200);
    assert.match(await res.text(), /^upstream \/index\.html/);
  });

  await check('upstream prefix from map is applied', async () => {
    await writeFile(mapFile, JSON.stringify({ 'run-1': `127.0.0.1:${upstreamPort}/proxy/8080` }));
    assert.match(await (await call(host, urlFor('run-1', exp, '/x'))).text(), /^upstream \/proxy\/8080\/x/);
  });

  await check('dead upstream 502', async () => {
    await writeFile(mapFile, JSON.stringify({ 'run-1': '127.0.0.1:1' }));
    assert.equal((await call(host, urlFor('run-1', exp))).status, 502);
  });

  await check('unknown task 404 after a valid grant', async () => {
    await writeFile(mapFile, '{}');
    assert.equal((await call(host, urlFor('run-9', exp))).status, 404);
  });
} finally {
  child.kill();
  upstream.close();
  await rm(root, { recursive: true, force: true });
}

console.log(`\n${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
