const endpoint = new URL(process.env.CSYNC_TEST_CONFLUENCE_TARGET);
if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1') throw new Error('Use the loopback test server.');

const fetchHttp = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const target = new URL(url);
  if (target.origin === 'https://api.media.atlassian.com' && target.pathname === '/file/fixture/binary') {
    return fetchHttp(new URL('/fixture-media/pulled.png', endpoint), init);
  }
  if (target.origin !== 'https://fixture.example.invalid') throw new Error('Unexpected outbound request in Confluence fixture.');
  return fetchHttp(new URL(target.pathname + target.search, endpoint), init);
};
