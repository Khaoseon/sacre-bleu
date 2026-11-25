// Stop hook: typecheck + unit tests (~3 s). Exit 2 blocks stopping and feeds the failure back.
import { spawnSync } from 'node:child_process';

const cwd = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
for (const [label, args] of [
  ['typecheck', ['run', '-s', 'typecheck']],
  ['unit tests', ['test', '--silent']],
]) {
  const run = spawnSync([npm, ...args].join(' '), { cwd, encoding: 'utf8', shell: true });
  if (run.status !== 0) {
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
      .trim()
      .split('\n')
      .slice(-40)
      .join('\n');
    process.stderr.write(`Stop blocked: ${label} failed. Fix it before finishing.\n${output}\n`);
    process.exit(2);
  }
}
