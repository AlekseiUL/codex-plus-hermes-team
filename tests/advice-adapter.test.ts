import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

// CLI-only installations need no Python. The Linux CI job has Python 3.
const python = process.platform === 'win32' ? 'python' : 'python3';
const missing = spawnSync(python, ['--version']).error?.code === 'ENOENT';

it.skipIf(missing && !process.env.CI)('checks the optional Python adapter offline', () => {
  const test = spawnSync(python, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_advice*.py'],
    { encoding: 'utf8', timeout: 5000 });
  expect(test.status, test.stderr || test.error?.message).toBe(0);
  expect(test.stderr).toMatch(/Ran [1-9]\d* tests?/);
});
