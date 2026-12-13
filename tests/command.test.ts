import { expect, it } from 'vitest';
import { CommandTimeoutError, runCommand } from '../src/command.js';

it('passes literal argv without a shell', async () => {
  const value = 'a; echo forbidden $(exit 9) "quoted"';
  const result = await runCommand(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', value]);
  expect(result.code).toBe(0);
  expect(result.stdout).toBe(value);
});
it('preserves exit code and stderr', async () => {
  const result = await runCommand(process.execPath, ['-e', 'process.stderr.write("fixture");process.exit(7)']);
  expect(result).toMatchObject({ code: 7, stderr: 'fixture' });
});
it('reports a killed timeout as non-success', async () => {
  await expect(runCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 50 }))
    .rejects.toBeInstanceOf(CommandTimeoutError);
}, 10000);
it('rejects a missing executable', async () => {
  await expect(runCommand('/nonexistent-synthetic-command', [])).rejects.toThrow();
});

it('removes worker identity and authority from a consultation subprocess', async () => {
  const result = await runCommand(process.execPath, [
    '-e', 'process.stdout.write(JSON.stringify([process.env.HERMES_KANBAN_TASK, process.env.HERMES_HOME, process.env.KEEP]))'
  ], {
    env: { HERMES_KANBAN_TASK: 'parent', HERMES_HOME: 'private', KEEP: 'yes' },
    unsetEnv: ['HERMES_HOME'],
    unsetEnvPrefixes: ['HERMES_KANBAN_']
  });
  expect(JSON.parse(result.stdout)).toEqual([null, null, 'yes']);
});

it.skipIf(process.platform === 'win32')('does not wait for a descendant holding an output pipe', async () => {
  const cmd = runCommand('sh', ['-c', 'sleep 8 & wait'], { timeoutMs: 75 });
  await expect(cmd).rejects.toBeInstanceOf(CommandTimeoutError);
}, 3000);
