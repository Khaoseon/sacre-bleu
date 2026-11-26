// Phone recipe: a local certificate authority and a server certificate for the PC's private
// IP, made with OpenSSL (shipped with Git for Windows). Everything stays in .phone/ (ignored
// by Git). Only .phone/sacre-bleu-ca.crt goes to the phones; the keys never leave the PC.
//   npm run phone:cert -- --host 192.168.1.10
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const host = args[args.indexOf('--host') + 1];
const privateIp = (ip) => {
  if (!ip || !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
};
if (args.indexOf('--host') < 0 || !privateIp(host))
  throw new Error('Usage : npm run phone:cert -- --host IP_PRIVÉE_DU_PC');
const dir = resolve('.phone');
mkdirSync(dir, { recursive: true });
const file = (name) => resolve(dir, name);
const openssl = (...params) =>
  execFileSync('openssl', params, { stdio: ['ignore', 'pipe', 'pipe'] });

// One authority per PC, kept across IP changes: the phones trust it once.
if (!existsSync(file('sacre-bleu-ca.key'))) {
  openssl('genrsa', '-out', file('sacre-bleu-ca.key'), '3072');
  openssl(
    'req',
    '-x509',
    '-new',
    '-key',
    file('sacre-bleu-ca.key'),
    '-sha256',
    '-days',
    '825',
    '-subj',
    '/CN=Sacre bleu recette locale',
    '-addext',
    'basicConstraints=critical,CA:TRUE,pathlen:0',
    '-addext',
    'keyUsage=critical,keyCertSign,cRLSign',
    '-out',
    file('sacre-bleu-ca.crt'),
  );
  console.log('Autorité créée : .phone/sacre-bleu-ca.crt (à installer sur les téléphones).');
}
writeFileSync(
  file('server.ext'),
  [
    'basicConstraints=CA:FALSE',
    'keyUsage=critical,digitalSignature,keyEncipherment',
    'extendedKeyUsage=serverAuth',
    `subjectAltName=IP:${host}`,
  ].join('\n'),
);
openssl('genrsa', '-out', file('server.key'), '2048');
openssl(
  'req',
  '-new',
  '-key',
  file('server.key'),
  '-subj',
  `/CN=${host}`,
  '-out',
  file('server.csr'),
);
// iOS refuses server certificates valid more than 825 days: one year is plenty.
openssl(
  'x509',
  '-req',
  '-in',
  file('server.csr'),
  '-CA',
  file('sacre-bleu-ca.crt'),
  '-CAkey',
  file('sacre-bleu-ca.key'),
  '-CAcreateserial',
  '-days',
  '365',
  '-sha256',
  '-extfile',
  file('server.ext'),
  '-out',
  file('server.crt'),
);
// The local Edge function must accept this origin for the Open Food Facts lookup.
writeFileSync(file('functions.env'), `OFF_ALLOWED_ORIGINS=https://${host}:4443\n`);
console.log(`Certificat serveur pour ${host} : .phone/server.crt et .phone/server.key.`);
