import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolve } from 'node:path';
import { runCommand } from '../src/command.js';
import { HermesCliProvider } from '../src/providers/hermes-cli.js';
import { BridgeConfigSchema } from '../src/types.js';

vi.mock('../src/command.js', () => ({ runCommand: vi.fn() }));
const run = vi.mocked(runCommand);
function provider(hermes = {}) {
  return new HermesCliProvider(BridgeConfigSchema.parse({
    hermes,
    agents: [{ profile: 'reader', toolsets: ['files'] }, { profile: 'off', disabled: true }],
    discovery: { enabled: false }
  }));
}
const read = { profile: 'reader', sideEffectPolicy: 'read_only', prompt: 'Check "a b" and $(literal)' } as const;
beforeEach(() => {
  run.mockReset();
  run.mockResolvedValue({ code: 0, stdout: 'done', stderr: '' });
});

describe('bounded consultation', () => {
  it('reports the read budget and passes a single literal query to chat', async () => {
    expect((await provider().health()).readOnlyMaxTurns).toBe(16);
    const result = await provider().askAgent({ ...read, timeoutMs: 900000 });
    const [, args, options] = run.mock.calls[1]!;
    expect(args).toEqual(['--profile', 'reader', 'chat', '-Q', '-t', 'files',
      '--max-turns', '16', '--source', 'tool', '-q', expect.stringContaining(read.prompt)]);
    expect(options?.timeoutMs).toBe(600000);
    expect(options?.unsetEnv).toContain('HERMES_ACCEPT_HOOKS');
    expect(options?.unsetEnvPrefixes).toContain('HERMES_KANBAN_');
    expect(result.text).toBe('done');
  });
  it.each(['local_files_allowed', 'external_side_effects_need_approval', 'external_side_effects_allowed'] as const)(
    'leaves %s at four turns and respects shorter timeouts', async sideEffectPolicy => {
      await provider().askAgent({ ...read, sideEffectPolicy, timeoutMs: 1250, toolsets: [] });
      const [, args, options] = run.mock.calls[0]!;
      expect(args[args.indexOf('--max-turns') + 1]).toBe('4');
      expect(args).not.toContain('-t');
      expect(options?.timeoutMs).toBe(1250);
    });
  it.each([[1, 'partial content', 'HERMES_INCOMPLETE'], [130, 'interrupted', 'HERMES_INTERRUPTED'],
    [0, '  ', 'HERMES_EMPTY_REPLY'], [null, '', 'HERMES_FAILED']] as const)(
    'rejects unusable replies (%s) without returning a transcript or retrying', async (code, stdout, label) => {
      run.mockResolvedValue({ code, stdout, stderr: 'private details\nsession_id: local-1234\n' });
      const result = provider().askAgent(read);
      await expect(result).rejects.toThrow(new RegExp(label + '.*max-turns=16.*session_id: local-1234'));
      await expect(result).rejects.not.toThrow(/partial content|private details/);
      expect(run).toHaveBeenCalledTimes(1);
    });
  it('accepts a discovered long name and only relays a session ID from stderr', async () => {
    const client = new HermesCliProvider(BridgeConfigSchema.parse({ discovery: { profilePrefix: 'team-' } }));
    run.mockResolvedValueOnce({code: 0, stdout: ' team-long-profile-name model running alias', stderr: ''});
    run.mockResolvedValueOnce({code: 0, stdout: 'ok', stderr: 'private details\nsession_id: local-ab12\n'});
    const response = await client.askAgent({ ...read, profile: 'team-long-profile-name' });
    expect(response.stderr).toBe('session_id: local-ab12');
    const discovery = run.mock.calls[0]![2]!;
    const consultation = run.mock.calls[1]![2]!;
    expect(discovery.unsetEnv).toContain('HERMES_HOME');
    expect(discovery.unsetEnv).toEqual(consultation.unsetEnv);
    expect(discovery.unsetEnvPrefixes).toEqual(consultation.unsetEnvPrefixes);
    expect(run).toHaveBeenCalledTimes(2);
  });
  it('rejects unknown profiles when discovery is disabled', async () => {
    await expect(provider().askAgent({ ...read, profile: 'missing' })).rejects.toThrow(/unknown/i);
    expect(run).not.toHaveBeenCalled();
  });
  it('does not invoke a disabled profile', async () => {
    await expect(provider().askAgent({ ...read, profile: 'off' })).rejects.toThrow(/disabled/i);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('configured SDK advice', () => {
  const sdkPython = resolve('fixture', '.venv', 'bin', 'python');
  const command = resolve('fixture', '.hermes', 'bin', 'hermes');
  const request = { profile: 'reader', prompt: 'One idea' };
  it('rejects relative SDK paths before running a command', async () => {
    await expect(provider({ sdkPython: 'python' }).askAgent(request)).rejects.toThrow(/ADVICE_SDK_INVALID_PATH/);
    expect(run).not.toHaveBeenCalled();
  });
  it('requires a zero-tool receipt and uses the configured installation', async () => {
    run.mockResolvedValue({ code: 0, stdout: '{"text":"ok","zeroToolsVerified":true}', stderr: '' });
    expect(await provider({ sdkPython, command }).askAgent(request)).toMatchObject({
      text: 'ok', sideEffectPolicy: 'advice_only', zeroToolsVerified: true
    });
    const [executable, args] = run.mock.calls[0]!;
    expect(executable).toBe(sdkPython);
    expect(args).toContain(resolve('fixture'));
    expect(args).not.toContain('files');
  });
  it.each([[1, 'partial'], [0, 'invalid'], [0, '{"text":"ok"}'],
    [0, '{"text":"  ","zeroToolsVerified":true}']] as const)(
    'never falls back to CLI after an SDK failure (%s)', async (code, stdout) => {
      run.mockResolvedValue({ code, stdout, stderr: 'private details' });
      const result = provider({ sdkPython, command }).askAgent(request);
      await expect(result).rejects.toThrow(/ADVICE/);
      await expect(result).rejects.not.toThrow(/private details/);
      expect(run).toHaveBeenCalledTimes(1);
    });
});
