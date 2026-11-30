// Migration rehearsal on a real copy, LOCAL STACK ONLY.
//   node scripts/backend/rehearse.mjs ABSOLUTE_EXTRACTION_FOLDER [--before-only] [--patch ABSOLUTE_SQL]
// 1. Resets the local database to the last migration the archive was taken at.
// 2. Imports the extracted data.sql in one guarded transaction and checks the archive fingerprints.
// 3. Records aggregate totals, applies the pending repository migrations, optionally runs an
//    untracked data patch (kept in .tmp/, never in Git), and records the totals again.
// Only counts are printed or written (.tmp/rehearsal-result.json); row contents never are.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { outsideGit } from './backup-archive.mjs';
import { fingerprintSQL, sameFingerprint } from './backup-plan.mjs';
import { restoreImportSQL } from './restore-import.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'before-only': { type: 'boolean', default: false }, patch: { type: 'string' } },
});
if (positionals.length !== 1)
  throw new Error('Usage: node scripts/backend/rehearse.mjs ABSOLUTE_EXTRACTION_FOLDER');
const root = process.cwd();
const folder = outsideGit(positionals[0], root);
const manifest = JSON.parse(readFileSync(`${folder}/manifest.json`, 'utf8'));
const applied = manifest.metadata.appliedMigrations;
const container = 'supabase_db_app_reserve';
const cli = 'node_modules/supabase/dist/supabase.js';

function run(label, command, args, input) {
  const result = spawnSync(command, args, {
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 300000,
  });
  if (result.status !== 0) {
    // Never echo stdout: it may contain private rows. stderr is reduced to its first error.
    const line = (result.stderr ?? '').split('\n').find((l) => /ERROR|error/.test(l)) ?? '';
    throw new Error(`${label} failed: ${line.slice(0, 200)}`);
  }
  return result.stdout;
}
const sql = (label, text) =>
  run(
    label,
    'docker',
    [
      'exec',
      '-i',
      container,
      'psql',
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      'postgres',
    ],
    text,
  );

const status = JSON.parse(
  run('Local stack status', process.execPath, [cli, 'status', '-o', 'json']),
);
const api = new URL(status.API_URL);
if (!['127.0.0.1', 'localhost'].includes(api.hostname))
  throw new Error('Rehearsal refuses a non-local Supabase stack.');

const version = applied.at(-1);
console.log(`Reset local database to archived migration ${version}.`);
run('Reset', process.execPath, [cli, 'db', 'reset', '--local', '--no-seed', '--version', version]);
sql('Import', restoreImportSQL(readFileSync(`${folder}/data.sql`, 'utf8')));
const tables = Object.keys(manifest.metadata.databaseFingerprint).sort();
const restored = JSON.parse(sql('Fingerprints', fingerprintSQL(tables)));
if (!sameFingerprint(manifest.metadata.databaseFingerprint, restored, tables))
  throw new Error('Imported data differs from the archive fingerprints.');
console.log(`Imported copy matches the archive (${tables.length} table fingerprints).`);

const totalsSQL = readFileSync('scripts/backend/rehearsal-totals.sql', 'utf8');
const totals = () => JSON.parse(sql('Totals', totalsSQL).trim().split('\n').at(-1));
const before = totals();
let after = null;
if (!values['before-only']) {
  run('Migration up', process.execPath, [cli, 'migration', 'up', '--local']);
  if (values.patch) sql('Data patch', readFileSync(outsideRepoOrTmp(values.patch), 'utf8'));
  after = totals();
}
function outsideRepoOrTmp(path) {
  // Patches hold household data: only .tmp/ (ignored) or a folder outside Git.
  const normalized = path.replaceAll('\\', '/');
  if (normalized.includes('/.tmp/')) return path;
  return outsideGit(path, root);
}
const keys = [...new Set([...Object.keys(before), ...Object.keys(after ?? {})])].sort();
const diff = after
  ? Object.fromEntries(
      keys
        .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
        .map((k) => [k, { before: before[k] ?? null, after: after[k] ?? null }]),
    )
  : null;
mkdirSync('.tmp', { recursive: true });
writeFileSync(
  '.tmp/rehearsal-result.json',
  JSON.stringify({ at: new Date().toISOString(), version, before, after, diff }, null, 2) + '\n',
);
console.log(JSON.stringify({ before, after, diff }, null, 2));
