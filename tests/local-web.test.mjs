import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startWeb } from '../dist/web/server.js';
import { workspace } from './helpers/fixtures.mjs';
import { localConfluence } from './helpers/local-confluence.mjs';

const execute = promisify(execFile);
const bin = fileURLToPath(new URL('../dist/sync.js', import.meta.url));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CONFLUENCE_') && key !== 'NODE_OPTIONS'));
const cli = (root, env, ...args) => execute(process.execPath, [bin, ...args, '--base', root], { env: { ...cleanEnv(), ...env }, timeout: 15_000 });

test('CLI uses the existing workspace for Fetch, selected Push and YAML-preserving Pull', async t => {
  const { root } = workspace(t);
  const fixture = await localConfluence(root);
  t.after(fixture.close);
  await cli(root, fixture.processEnv, 'fetch', '--refresh');
  await cli(root, fixture.processEnv, 'push', 'send.md');
  await cli(root, fixture.processEnv, 'pull', '--remote-only');
  await cli(root, fixture.processEnv, 'pull', '--remote-only');
  fixture.check();
  assert.equal(fixture.calls.filter(([method, path]) => method === 'GET' && path === '/fixture-media/pulled.png').length, 1);
});

test('local HTTP server runs Fetch, preview, selected Push and YAML-preserving Pull in the CLI child', async t => {
  const { root } = workspace(t);
  const fixture = await localConfluence(root);
  t.after(fixture.close);
  const envKeys = new Set([...Object.keys(process.env).filter(key => key.startsWith('CONFLUENCE_')), ...Object.keys(fixture.processEnv)]);
  for (const key of envKeys) {
    const value = fixture.processEnv[key];
    const previous = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const { server, url, token } = await startWeb({ start: root, port: 0 });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const body = { base: root, envId: '', referenceRoots: [], target: '', verify: false };
  const request = async (path, input) => {
    const response = await fetch(url + '/api/' + path, {
      headers: { 'X-Csync-Token': token, 'Content-Type': 'application/json' },
      ...(input === undefined ? {} : { method: 'POST', body: JSON.stringify(input) }),
    });
    const value = await response.json();
    assert.ok(response.ok, value.error);
    return value;
  };
  const job = async (path, input) => {
    await request('sync/' + path, input);
    for (let i = 0; i < 150; i++) {
      const { job: result } = await request('sync/job');
      if (result.state !== 'running') {
        assert.equal(result.state, 'succeeded', result.log);
        return result;
      }
      await delay(50);
    }
    assert.fail('Local sync job did not finish');
  };
  await job('fetch', body);
  await request('sync/staging', { ...body, action: 'add', paths: ['send.md'] });
  const preview = await job('preview', body);
  assert.ok(preview.planId);
  await job('push', { planId: preview.planId });
  await job('pull', { ...body, remoteOnly: true, format: 'obsidian' });
  await job('pull', { ...body, remoteOnly: true, format: 'obsidian' });
  fixture.check();
  assert.equal(fixture.calls.filter(([method, path]) => method === 'GET' && path === '/fixture-media/pulled.png').length, 1);
});

test('web rejects retired modes and external bind options before starting', async t => {
  const { root } = workspace(t);
  for (const args of [
    ['--hosted'], ['--ui', 'https://example.invalid'], ['--host', '0.0.0.0'],
    ['--bind=0.0.0.0'], ['--hostname', '::'], ['--listen', '0.0.0.0'],
  ]) {
    await assert.rejects(cli(root, {}, '--no-color', 'web', '--no-open', ...args), error =>
      error.code === 1 && /지원하지 않는 웹 옵션/.test(error.stderr) && !error.stdout.includes('문서 웹:'));
  }
});

test('web listens on loopback and exposes neither the old relay nor browser sessions', async t => {
  const { root } = workspace(t);
  const { server, url, token } = await startWeb({ start: root, port: 0 });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  assert.equal(server.address().address, '127.0.0.1');
  const port = new URL(url).port;
  assert.equal((await fetch('http://localhost:' + port)).status, 200);
  const address = Object.values(networkInterfaces()).flat().find(info => info?.family === 'IPv4' && !info.internal)?.address;
  if (address) await assert.rejects(fetch(`http://${address}:${port}`, { signal: AbortSignal.timeout(1500) }));
  for (const path of ['/api/confluence', '/api/blob-upload', '/api/cleanup-transfers', '/api/browser/session']) {
    assert.equal((await fetch(url + path, { method: 'POST', headers: { 'X-Csync-Token': token, 'Content-Type': 'application/json' }, body: '{}' })).status, 404);
  }
  const foreign = await fetch(url + '/api/connection', { headers: { Origin: 'https://example.invalid', 'X-Csync-Token': token } });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get('access-control-allow-origin'), null);
});
