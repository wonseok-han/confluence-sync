import test from 'node:test';
import assert from 'node:assert/strict';
import { ConfluenceDownloadError, createClient } from '../dist/confluence/client.js';

const site = 'https://fixture.example.invalid';
const gateway = 'https://api.atlassian.com/ex/confluence/fixture-tenant';
const media = 'https://api.media.atlassian.com';
const cdn = 'https://media-cdn.atlassian.com';
const download = '/wiki/download/demo.png';
const bytes = Uint8Array.from([0, 42, 255]);
const authorization = 'Basic ' + Buffer.from('fixture@example.invalid:fixture-token').toString('base64');
const client = baseUrl => createClient({ baseUrl, email: 'fixture@example.invalid', token: 'fixture-token' }, { force: false, verify: false });

function responses(t, steps) {
  let count = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const expected = steps[count++];
    assert.ok(expected, 'No additional attachment requests are expected');
    assert.equal(url, expected.url);
    assert.equal(init.redirect, 'manual');
    assert.equal(new Headers(init.headers).get('Authorization'), expected.trusted ? authorization : null);
    return expected.location
      ? new Response(null, { status: expected.status ?? 302, headers: { Location: expected.location } })
      : new Response(expected.status ? null : bytes, { status: expected.status ?? 200 });
  });
  t.after(() => assert.equal(count, steps.length));
}

test('attachment download authenticates normal relative, root-relative and absolute links for the configured site', async t => {
  const links = ['download/demo.png', '/download/demo.png', download, site + download];
  responses(t, links.map(() => ({ url: site + download, trusted: true })));
  for (const link of links) assert.deepEqual(await client(site + '/wiki/').downloadAttachment(link), Buffer.from(bytes));
});

test('the configured scoped gateway preserves the tenant for both relative link forms and absolute links', async t => {
  const links = ['/download/demo.png', download, gateway + download];
  const encodedName = gateway + '/wiki/download/two%20words.png';
  responses(t, [...links.map(() => ({ url: gateway + download, trusted: true })), { url: encodedName, trusted: true }]);
  for (const link of links) assert.deepEqual(await client(gateway + '/wiki').downloadAttachment(link), Buffer.from(bytes));
  assert.deepEqual(await client(gateway + '/wiki').downloadAttachment(encodedName), Buffer.from(bytes));
});

test('a trusted relative redirect keeps authorization and supported media redirects omit it', async t => {
  responses(t, [
    { url: site + download, trusted: true, location: 'next.png' },
    { url: site + '/wiki/download/next.png', trusted: true, location: media + '/file/demo/binary?download=1' },
    { url: media + '/file/demo/binary?download=1', trusted: false, location: cdn + '/file/demo', status: 307 },
    { url: cdn + '/file/demo', trusted: false },
  ]);
  assert.deepEqual(await client(site + '/wiki').downloadAttachment(download), Buffer.from(bytes));
});

test('returning from a media redirect does not reinstate authorization', async t => {
  responses(t, [
    { url: gateway + download, trusted: true, location: media + '/file/demo/binary' },
    { url: media + '/file/demo/binary', trusted: false, location: gateway + download },
    { url: gateway + download, trusted: false },
  ]);
  assert.deepEqual(await client(gateway + '/wiki').downloadAttachment(download), Buffer.from(bytes));
});

test('unverified HTTPS destinations, cleartext or other scoped tenants receive no request', async t => {
  responses(t, []);
  await assert.rejects(client(site + '/wiki').downloadAttachment('https://separate.example.invalid' + download), /신뢰할 수 없는/);
  await assert.rejects(client(site + '/wiki').downloadAttachment('http://fixture.example.invalid' + download), /신뢰할 수 없는/);
  await assert.rejects(client(gateway + '/wiki').downloadAttachment('https://api.atlassian.com/ex/confluence/separate-tenant' + download), /신뢰할 수 없는/);
});

test('the scoped gateway must be configured with a tenant and its documented origin', async t => {
  responses(t, []);
  await assert.rejects(client('https://api.atlassian.com/wiki').downloadAttachment(download), /테넌트 주소/);
  await assert.rejects(client('https://api.atlassian.com:8443/ex/confluence/fixture-tenant/wiki').downloadAttachment(download), /테넌트 주소/);
});

test('each redirect destination must remain trusted HTTPS or supported media', async t => {
  for (const [base, target] of [
    [site, 'https://separate.example.invalid' + download],
    [site, 'http://fixture.example.invalid' + download],
    [gateway, 'https://api.atlassian.com/ex/confluence/separate-tenant' + download],
  ]) {
    await t.test(`rejects a transition from ${base} to a destination outside its policy`, async t => {
      responses(t, [{ url: base + download, trusted: true, location: target }]);
      await assert.rejects(client(base + '/wiki').downloadAttachment(download), /신뢰할 수 없는/);
    });
  }
});

test('a missing attachment after a supported redirect retains its HTTP 404 error', async t => {
  responses(t, [
    { url: site + download, trusted: true, location: media + '/file/demo/binary' },
    { url: media + '/file/demo/binary', status: 404 },
  ]);
  await assert.rejects(client(site + '/wiki').downloadAttachment(download), error =>
    error instanceof ConfluenceDownloadError && error.status === 404);
});
