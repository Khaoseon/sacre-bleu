// Phone recipe build: the app pointed at https://IP_DU_PC:4443, where phone:serve proxies
// the LOCAL Supabase stack. Never a hosted project (refused by the phone mode).
//   npm run phone:build -- --host 192.168.1.10
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const host = args[args.indexOf('--host') + 1];
if (args.indexOf('--host') < 0 || !host)
  throw new Error('Usage : npm run phone:build -- --host IP_PRIVÉE_DU_PC');
const cli = JSON.parse(readFileSync('node_modules/supabase/package.json', 'utf8'));
const status = JSON.parse(
  execFileSync(
    process.execPath,
    [resolve('node_modules/supabase', cli.bin.supabase), 'status', '-o', 'json'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ),
);
if (!['127.0.0.1', 'localhost'].includes(new URL(status.API_URL).hostname))
  throw new Error('La recette sur téléphone passe uniquement par la pile Supabase locale.');
const key = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
const result = spawnSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-b'], {
  stdio: 'inherit',
});
if (result.status) process.exit(result.status);
const build = spawnSync(
  process.execPath,
  [resolve('node_modules/vite/bin/vite.js'), 'build', '--mode', 'phone'],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      VITE_SUPABASE_URL: `https://${host}:4443`,
      VITE_SUPABASE_PUBLISHABLE_KEY: key,
    },
  },
);
if (build.status) process.exit(build.status);
console.log(`dist-phone prêt pour https://${host}:4443 (pile locale).`);
