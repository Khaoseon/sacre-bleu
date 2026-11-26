// Phone recipe: a local certificate authority and a server certificate for the PC's private
// IP, made with OpenSSL (shipped with Git for Windows). Everything lives OUTSIDE the
// repository (scripts/phone-dir.mjs, default ~/.sacre-bleu-recette). Only the authority's
// public certificate goes to the phones; the private keys never leave the PC.
//
// The authority is name-constrained (critical nameConstraints): it can only vouch for
// private IPv4 addresses (10/8, 172.16/12, 192.168/16) and for no DNS name or e-mail, so
// even if its key leaked it could not impersonate any public website.
//   npm run phone:cert -- --host 192.168.1.10
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { phoneDir } from './phone-dir.mjs';

export const NAME_CONSTRAINTS = [
  'critical',
  'permitted;IP:10.0.0.0/255.0.0.0',
  'permitted;IP:172.16.0.0/255.240.0.0',
  'permitted;IP:192.168.0.0/255.255.0.0',
  'permitted;DNS:recette.invalid',
  'permitted;email:recette.invalid',
].join(',');

const args = process.argv.slice(2);
const host = args[args.indexOf('--host') + 1];
const privateIp = (ip) => {
  if (!ip || !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
};
if (args.indexOf('--host') < 0 || !privateIp(host))
  throw new Error('Usage : npm run phone:cert -- --host IP_PRIVÉE_DU_PC');
const dir = phoneDir();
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
    '-addext',
    `nameConstraints=${NAME_CONSTRAINTS}`,
    '-out',
    file('sacre-bleu-ca.crt'),
  );
  console.log(`Autorité créée : ${file('sacre-bleu-ca.crt')} (à installer sur les téléphones).`);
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
// The subject is not a host name: only the IP in subjectAltName identifies the server.
openssl(
  'req',
  '-new',
  '-key',
  file('server.key'),
  '-subj',
  '/O=Sacre bleu/CN=Serveur de recette',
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
console.log(`Certificat serveur pour ${host} dans ${dir}.`);
