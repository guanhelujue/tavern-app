const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLocalComfyLauncher, normaliseBaseUrl, securityError } = require('./comfyui-launcher.cjs');

function request(port, { method = 'GET', path = '/api/local-comfy', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, method, path, headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
      let text = ''; res.setEncoding('utf8'); res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject); req.end(body);
  });
}

async function serverFor(options = {}) {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-comfy-launcher-'));
  const launcher = createLocalComfyLauncher({ projectRoot, ...options });
  const server = http.createServer((req, res) => launcher.handle(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.once('close', () => {
    if (path.dirname(projectRoot) === path.resolve(os.tmpdir()) && path.basename(projectRoot).startsWith('tavern-comfy-launcher-')) {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });
  return { server, launcher, port: server.address().port };
}

function localHeaders(port, origin = `http://localhost:${port}`) {
  return { Origin: origin, 'X-Tavern-Local-Launch': '1', 'Sec-Fetch-Site': 'same-origin' };
}

test('validates loopback base urls', () => {
  assert.equal(normaliseBaseUrl('http://127.0.0.1:8188'), 'http://127.0.0.1:8188');
  assert.equal(normaliseBaseUrl('http://localhost:8188/'), 'http://127.0.0.1:8188');
  assert.equal(normaliseBaseUrl('http://127.0.0.1:8188/api'), null);
  assert.equal(normaliseBaseUrl('http://127.0.0.1:8188?x=1'), null);
  assert.equal(normaliseBaseUrl('http://example.com:8188'), null);
});

test('rejects missing launch mark, foreign origin and cross-site requests', async (t) => {
  const { server, port } = await serverFor({ probe: async () => false }); t.after(() => server.close());
  assert.equal((await request(port)).status, 403);
  assert.equal((await request(port, { headers: { ...localHeaders(port, 'https://evil.test') } })).status, 403);
  assert.equal((await request(port, { headers: { ...localHeaders(port), 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await request(port, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tavern-Local-Launch': '1' }, body: '{}' })).status, 403);
});

test('rejects invalid body and exposes stopped state', async (t) => {
  const { server, port } = await serverFor({ probe: async () => false }); t.after(() => server.close());
  const invalid = await request(port, { method: 'POST', headers: { ...localHeaders(port), 'Content-Type': 'application/json' }, body: JSON.stringify({ baseUrl: 'http://evil:8188' }) });
  assert.equal(invalid.status, 400);
  const status = await request(port, { headers: localHeaders(port) });
  assert.equal(status.status, 200); assert.equal(status.body.state, 'stopped');
});

test('returns ready without spawning when ComfyUI is already running', async (t) => {
  let spawned = 0;
  const { server, port } = await serverFor({ probe: async () => true, spawnProcess: () => { spawned += 1; throw new Error('must not spawn'); } }); t.after(() => server.close());
  const result = await request(port, { method: 'POST', headers: { ...localHeaders(port), 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(result.status, 202); assert.equal(result.body.state, 'starting'); assert.equal(spawned, 0);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal((await request(port, { headers: localHeaders(port) })).body.state, 'ready');
});

test('coalesces concurrent starts and reports ready', async (t) => {
  let spawned = 0; let probes = 0;
  const probe = async () => { probes += 1; return probes > 1; };
  const spawnProcess = () => { spawned += 1; const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); setTimeout(() => child.emit('close', 0), 10); return child; };
  const { server, port } = await serverFor({ probe, spawnProcess }); t.after(() => server.close());
  const headers = { ...localHeaders(port), 'Content-Type': 'application/json' };
  const [first, second] = await Promise.all([request(port, { method: 'POST', headers, body: '{}' }), request(port, { method: 'POST', headers, body: '{}' })]);
  assert.equal(first.status, 202); assert.equal(second.status, 202); assert.equal(spawned, 1);
  assert.equal(first.body.state, 'starting'); assert.equal(second.body.state, 'starting');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await request(port, { headers: localHeaders(port) })).body.state, 'ready');
});

test('requires exact same-origin, correct port, and a loopback peer', async (t) => {
  const { server, port } = await serverFor({ probe: async () => false }); t.after(() => server.close());
  for (const headers of [
    { ...localHeaders(port), Host: 'evil.test' },
    { ...localHeaders(port), Host: 'localhost' },
    { ...localHeaders(port), Origin: `http://localhost:${port + 1}` },
    { ...localHeaders(port), Origin: `http://127.0.0.1:${port}` },
    { ...localHeaders(port), Origin: `http://localhost:${port}/path` },
  ]) assert.equal((await request(port, { headers })).status, 403);
  assert.match(securityError({ headers: { host: `localhost:${port}`, ...localHeaders(port) }, socket: { remoteAddress: '192.168.1.20', localPort: port } }), /本机/);
});

test('rejects malformed, extra and oversized payloads without spawning', async (t) => {
  let spawned = 0;
  const { server, port } = await serverFor({ probe: async () => false, spawnProcess: () => { spawned++; } }); t.after(() => server.close());
  for (const body of ['null', '[]', '"command"', '{', '{"command":"anything"}', '{"baseUrl":1}', 'x'.repeat(4100)]) {
    assert.equal((await request(port, { method: 'POST', headers: localHeaders(port), body })).status, 400);
  }
  assert.equal(spawned, 0);
});

test('turns synchronous spawn errors into failed state and logs the cause', async (t) => {
  const { server, launcher, port } = await serverFor({ probe: async () => false, spawnProcess: () => { throw new Error('missing powershell'); } }); t.after(() => server.close());
  await request(port, { method: 'POST', headers: localHeaders(port), body: '{}' });
  const result = await request(port, { headers: localHeaders(port) });
  assert.equal(result.body.state, 'failed');
  assert.match(fs.readFileSync(launcher.snapshot().logPath, 'utf8'), /missing powershell/);
});

test('does not treat an exit code of zero as service readiness', async (t) => {
  const child = new EventEmitter();
  const { server, port } = await serverFor({ probe: async () => false, spawnProcess: () => child }); t.after(() => server.close());
  const start = await request(port, { method: 'POST', headers: localHeaders(port), body: '{}' });
  assert.equal(start.body.state, 'starting');
  child.emit('close', 0);
  assert.equal((await request(port, { headers: localHeaders(port) })).body.state, 'failed');
});

test('keeps the launch lock after timeout until the child has closed', async (t) => {
  let spawned = 0;
  let online = false;
  const child = new EventEmitter();
  const { server, port } = await serverFor({ timeoutMs: 5, probe: async () => online, spawnProcess: () => { spawned++; return child; } }); t.after(() => server.close());
  await request(port, { method: 'POST', headers: localHeaders(port), body: '{}' });
  await new Promise((resolve) => setTimeout(resolve, 15));
  const result = await request(port, { method: 'POST', headers: localHeaders(port), body: '{}' });
  assert.equal(result.body.state, 'failed'); assert.match(result.body.message, /超时/); assert.equal(spawned, 1);
  online = true;
  child.emit('close', 0);
  assert.equal((await request(port, { headers: localHeaders(port) })).body.state, 'ready');
});

test('uses a fixed script with local startup arguments', async (t) => {
  let actualArgs;
  const child = new EventEmitter();
  const { server, port } = await serverFor({ probe: async () => false, spawnProcess: (args) => { actualArgs = args; return child; } }); t.after(() => server.close());
  await request(port, { method: 'POST', headers: localHeaders(port), body: '{"baseUrl":"http://localhost:8188"}' });
  assert.match(actualArgs[actualArgs.indexOf('-File') + 1], /scripts[\\/]start-comfyui\.ps1$/);
  assert.deepEqual(actualArgs.slice(-6), ['-Listen', '127.0.0.1', '-Port', '8188', '-CorsOrigin', `http://localhost:${port}`]);
  child.emit('close', 1);
});

test('reports spawn failures with a log path', async (t) => {
  const { server, port } = await serverFor({ probe: async () => false, spawnProcess: () => { const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); setTimeout(() => child.emit('error', new Error('spawn failed')), 1); return child; } }); t.after(() => server.close());
  await request(port, { method: 'POST', headers: { ...localHeaders(port), 'Content-Type': 'application/json' }, body: '{}' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const result = await request(port, { headers: localHeaders(port) });
  assert.equal(result.body.state, 'failed'); assert.match(result.body.logPath, /launcher\.log$/);
});
