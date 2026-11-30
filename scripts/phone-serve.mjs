// Phone recipe server (docs/refonte/RECETTE.md). On the PC's private IP only, for the listed
// phones only:
//   https://IP:4443/       the dist-phone build, and /auth, /rest, /functions, /storage
//                          proxied to the LOCAL Supabase stack (same origin: no mixed
//                          content, no CORS);
//   http://IP:4080/sacre-bleu-ca.crt  the public certificate of the local authority, to
//                          install it on the phones (nothing else is served over HTTP).
//   npm run phone:serve -- --host IP_PC --allow IP_IPHONE --allow IP_SAMSUNG
//     [--cert server.crt --key server.key]   (default: the recipe folder, scripts/phone-dir.mjs)
import { createServer } from 'node:https';
import { createServer as createPlainServer, request as forward } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import { phoneDir } from './phone-dir.mjs';

const usage =
  'Usage : npm run phone:serve -- --host IP_PC --allow IP_TELEPHONE [--allow IP_SECOND_TELEPHONE] [--cert server.crt --key server.key]';
export function options(args) {
  const values = new Map();
  for (let i = 0; i < args.length; i += 2) {
    if (
      !['--host', '--cert', '--key', '--allow'].includes(args[i]) ||
      !args[i + 1] ||
      args[i + 1].startsWith('--')
    )
      throw new Error(usage);
    if (args[i] !== '--allow' && values.has(args[i])) throw new Error('Option répétée.');
    values.set(args[i], [...(values.get(args[i]) ?? []), args[i + 1]]);
  }
  const host = values.get('--host')?.[0];
  const cert = values.get('--cert')?.[0] ?? resolve(phoneDir(), 'server.crt');
  const key = values.get('--key')?.[0] ?? resolve(phoneDir(), 'server.key');
  const allowed = values.get('--allow') ?? [];
  const privateIp = (ip) => {
    if (!ip || !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false;
    const [a, b, c, d] = ip.split('.').map(Number);
    return (
      [a, b, c, d].every((part) => part <= 255) &&
      (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
    );
  };
  if (!privateIp(host) || !allowed.length || allowed.some((ip) => !privateIp(ip)))
    throw new Error('Indiquez l’IP privée du PC et les IP privées autorisées des téléphones.');
  return { host, cert, key, allowed };
}

/** Supabase paths forwarded to the local stack; everything else is the static build. */
export const PROXIED = ['/auth/v1/', '/rest/v1/', '/functions/v1/', '/storage/v1/'];
export const proxied = (url) => {
  try {
    const { pathname } = new URL(url, 'https://local.invalid');
    return PROXIED.some((prefix) => pathname.startsWith(prefix)) && !pathname.includes('..');
  } catch {
    return false;
  }
};

export function assetPath(root, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(url, 'https://local.invalid').pathname);
  } catch {
    return null;
  }
  if (
    pathname.includes('\\') ||
    pathname.includes('\0') ||
    pathname.split('/').some((part) => part.startsWith('.'))
  )
    return null;
  const target = resolve(root, `.${pathname}`);
  return target === root || target.startsWith(`${root}${sep}`) ? target : null;
}

function localApiPort() {
  const port = Number(
    readFileSync('supabase/config.toml', 'utf8').match(/\[api\][^[]*?\nport\s*=\s*(\d+)/)?.[1],
  );
  if (!port)
    throw new Error('Port de l’API Supabase locale introuvable dans supabase/config.toml.');
  return port;
}

async function main() {
  const config = options(process.argv.slice(2));
  if (
    !Object.values(networkInterfaces())
      .flat()
      .some((address) => address?.address === config.host && !address.internal)
  )
    throw new Error('Cette IP n’appartient pas à une interface réseau locale.');
  const root = await realpath('dist-phone').catch(() => {
    throw new Error('Build absent : npm run phone:build -- --host ' + config.host);
  });
  await stat(resolve(root, 'index.html'));
  const apiPort = localApiPort();
  const allowed = (request) => config.allowed.includes(request.socket.remoteAddress);
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8',
  };
  const server = createServer(
    { cert: await readFile(config.cert), key: await readFile(config.key), minVersion: 'TLSv1.2' },
    async (request, response) => {
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Referrer-Policy', 'no-referrer');
      if (!allowed(request) || request.headers.host !== `${config.host}:4443`) {
        response.writeHead(403).end();
        return;
      }
      if (proxied(request.url)) {
        // Same origin for the phone; the local stack sees an ordinary local client.
        const upstream = forward(
          {
            host: '127.0.0.1',
            port: apiPort,
            method: request.method,
            path: request.url,
            headers: { ...request.headers, host: `127.0.0.1:${apiPort}` },
          },
          (reply) => {
            response.writeHead(reply.statusCode ?? 502, reply.headers);
            reply.pipe(response);
          },
        );
        upstream.on('error', () => {
          if (!response.headersSent) response.writeHead(502);
          response.end();
        });
        request.pipe(upstream);
        return;
      }
      response.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
      response.setHeader('Cache-Control', 'no-store');
      if (!['GET', 'HEAD'].includes(request.method)) {
        response.writeHead(405).end();
        return;
      }
      const target = assetPath(root, request.url);
      if (!target) {
        response.writeHead(400).end();
        return;
      }
      try {
        let file = target;
        try {
          if (!(await stat(file)).isFile()) file = resolve(root, 'index.html');
        } catch {
          if (extname(file)) throw new Error();
          file = resolve(root, 'index.html');
        }
        const actual = await realpath(file);
        if (!actual.startsWith(`${root}${sep}`)) throw new Error();
        const data = await readFile(actual);
        response.writeHead(200, {
          'Content-Type': types[extname(actual)] ?? 'application/octet-stream',
        });
        response.end(request.method === 'HEAD' ? undefined : data);
      } catch {
        response.writeHead(404).end();
      }
    },
  );
  // Only the authority's public certificate over plain HTTP, to install it once.
  const authority = await readFile(resolve(phoneDir(), 'sacre-bleu-ca.crt')).catch(() => null);
  const plain = createPlainServer((request, response) => {
    if (!allowed(request) || !authority || request.url !== '/sacre-bleu-ca.crt') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'application/x-x509-ca-cert',
      'Content-Disposition': 'attachment; filename="sacre-bleu-ca.crt"',
    });
    response.end(authority);
  });
  for (const s of [server, plain])
    s.on('error', (error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  server.listen(4443, config.host, () =>
    console.log(
      `Recette : https://${config.host}:4443/ (pile locale sur le port ${apiPort}) — Ctrl+C pour arrêter.`,
    ),
  );
  if (authority)
    plain.listen(4080, config.host, () =>
      console.log(`Certificat à installer : http://${config.host}:4080/sacre-bleu-ca.crt`),
    );
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
