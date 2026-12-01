import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { mappingPass } from '../../dist/sync/pull.js';

export async function localConfluence(root) {
  const upload = Buffer.from('fixture-upload-bytes');
  const download = Buffer.from('fixture-download-bytes');
  const legacy = '---\ntitle: [Demo]suffix\npageId: 101\n# Retain me\ntags: [one, two]\nlocal:\n  enabled: true\n---\n\nOld body\n';
  const outgoing = '# Outgoing\n\n![Fixture](attachments/send/send.png)\n';
  const pages = [
    { id: '100', title: 'Home', spaceId: 'space', version: { number: 1 } },
    { id: '101', title: '[Demo]suffix', spaceId: 'space', parentId: '100', version: { number: 2 } },
  ];
  const writes = [];
  const calls = [];
  const errors = [];
  let origin;
  const server = createServer(async (request, response) => {
    const reply = (value, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    try {
      const url = new URL(request.url, origin);
      const path = url.pathname;
      calls.push([request.method, path]);
      if (request.method === 'GET' && path === '/fixture-media/pulled.png') {
        assert.equal(request.headers.authorization, undefined);
        return response.writeHead(200).end(download);
      }
      assert.equal(request.headers.authorization, 'Basic ' + Buffer.from('fixture@example.invalid:fixture-token').toString('base64'));
      if (request.method === 'GET') {
        if (path === '/wiki/api/v2/spaces') return reply({ results: [{ id: 'space', homepageId: '100' }] });
        if (path === '/wiki/api/v2/pages') return reply({ results: pages });
        const value = pages.find(p => path === '/wiki/api/v2/pages/' + p.id || path === '/wiki/rest/api/content/' + p.id);
        if (value && path.includes('/api/v2/')) return reply(value);
        if (value && url.searchParams.get('expand') === 'ancestors,space,version') {
          return reply({ ...value, type: 'page', space: { id: 'space' }, ancestors: value.parentId ? [{ id: '100', title: 'Home' }] : [] });
        }
        if (value?.id === '101' && url.searchParams.get('expand') === 'body.export_view,body.storage,version') {
          const html = '<p>Remote fixture body</p><img src="/download/attachments/101/pulled.png"/>';
          return reply({ ...value, type: 'page', body: { export_view: { value: html }, storage: { value: html } } });
        }
        if (path === '/wiki/rest/api/content/101/child/attachment') {
          return reply({ results: [{ title: 'pulled.png', _links: { download: '/download/attachments/101/pulled.png' } }] });
        }
        if (path === '/wiki/rest/api/content/102/child/attachment' && url.searchParams.get('filename') === 'send.png') return reply({ results: [] });
        if (path === '/wiki/download/attachments/101/pulled.png') {
          return response.writeHead(302, { Location: 'https://api.media.atlassian.com/file/fixture/binary' }).end();
        }
      } else if (request.method === 'POST') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        if (path === '/wiki/api/v2/pages') {
          const data = JSON.parse(bytes);
          assert.equal(data.title, 'Outgoing');
          assert.equal(data.parentId, '100');
          assert.match(data.body.value, /send\.png/);
          const page = { id: '102', title: data.title, parentId: '100', spaceId: 'space', version: { number: 1 } };
          pages.push(page);
          writes.push('page');
          return reply(page);
        }
        if (path === '/wiki/rest/api/content/102/child/attachment') {
          assert.match(request.headers['content-type'], /multipart\/form-data/);
          assert.ok(bytes.includes(upload));
          writes.push('attachment');
          return reply({ results: [] });
        }
      }
      throw new Error(`Unexpected fixture route: ${request.method} ${path}`);
    } catch (error) {
      errors.push(error.message);
      reply({ error: error.message }, 400);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;

  const put = (path, bytes) => {
    const output = join(root, path);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, bytes);
    return output;
  };
  const mapping = join(root, '.csync/mapping.json');
  const baseUrl = 'https://fixture.example.invalid/wiki';
  const env = `CONFLUENCE_BASE_URL=${baseUrl}\nCONFLUENCE_EMAIL=fixture@example.invalid\nCONFLUENCE_API_TOKEN=fixture-token\nCONFLUENCE_SPACE_KEY=TEST\n`;
  put('.env', env);
  put('.csync/workspace.json', JSON.stringify({
    version: 2,
    connection: { baseUrl, spaceKey: 'TEST', spaceId: 'space', homepageId: '100' },
    remoteRoot: { id: '100', type: 'page', path: '/' },
  }));
  const paths = new Map([['100', put('README.md', '# Home\n')], ['101', put('existing.md', legacy)]]);
  put('send.md', outgoing);
  put('attachments/send/send.png', upload);
  await mappingPass(root, mapping, paths, new Map(), new Map([['100', 1], ['101', 1]]), new Map([['101', '100']]));
  return {
    calls, writes,
    processEnv: {
      NODE_OPTIONS: '--import=' + new URL('./local-confluence-preload.mjs', import.meta.url).href,
      CSYNC_TEST_CONFLUENCE_TARGET: origin,
    },
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }),
    check() {
      const text = readFileSync(join(root, 'existing.md'), 'utf8');
      const header = parse(text.split('\n---\n')[0].slice(4));
      assert.deepEqual(header, { title: '[Demo]suffix', pageId: '101', spaceKey: 'TEST', tags: ['one', 'two'], local: { enabled: true } });
      assert.match(text, /# Retain me/);
      assert.match(text, /Remote fixture body/);
      assert.deepEqual(readFileSync(join(root, 'attachments/existing/pulled.png')), download);
      assert.deepEqual(readFileSync(join(root, 'attachments/send/send.png')), upload);
      assert.equal(readFileSync(join(root, 'send.md'), 'utf8'), outgoing);
      assert.equal(readFileSync(join(root, '.env'), 'utf8'), env);
      const entries = JSON.parse(readFileSync(mapping, 'utf8'));
      assert.equal(entries['send.md'].pageId, '102');
      assert.equal(entries['existing.md'].remoteVersion, 2);
      assert.equal(readFileSync(join(root, '.csync/objects', entries['existing.md'].sourceObject + '.md'), 'utf8'), text);
      assert.deepEqual(writes, ['page', 'attachment']);
      assert.deepEqual(errors, []);
    },
  };
}
