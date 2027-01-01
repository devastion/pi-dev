import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { asObject, isStringList, parseJson } from '../../extensions/json.ts';

const [tarball = '', manifestFile = ''] = process.argv.slice(2);
const bytes = readFileSync(tarball);
const manifest = asObject(parseJson(readFileSync(manifestFile, 'utf8')));
const name = String(manifest.name);
const version = String(manifest.version);
const published = isStringList(manifest.publishedVersions)
  ? manifest.publishedVersions
  : [version];
const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;

const server = createServer((request, response) => {
  if (request.url === '/package.tgz') {
    response.end(bytes);
    return;
  }
  if (request.url !== `/${name}`) {
    response.writeHead(404).end('{}');
    return;
  }
  const dist = {
    tarball: `http://${request.headers.host ?? ''}/package.tgz`,
    integrity,
  };
  response.setHeader('content-type', 'application/json');
  response.end(
    JSON.stringify({
      name,
      'dist-tags': { latest: version },
      versions: Object.fromEntries(
        published.map((each) => [each, { ...manifest, version: each, dist }]),
      ),
    }),
  );
});

server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  console.log(typeof address === 'object' ? String(address?.port) : address);
});
