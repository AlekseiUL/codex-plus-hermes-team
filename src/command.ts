import { spawn } from "node:child_process";
import type { CommandResult } from "./types.js";

export class CommandTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Command timed out after ${timeoutMs}ms.`);
    this.name = "CommandTimeoutError";
  }
}

export function runCommand(
  command: string,
  args: string[],
  options: {
    cwd?: string | undefined;
    env?: NodeJS.ProcessEnv | undefined;
    unsetEnv?: string[] | undefined;
    unsetEnvPrefixes?: string[] | undefined;
    timeoutMs?: number | undefined;
  } = {}
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const ownsProcessGroup = process.platform !== "win32";
    const env = { ...process.env, ...options.env };
    for (const name of options.unsetEnv ?? []) {
      delete env[name];
    }
    for (const prefix of options.unsetEnvPrefixes ?? []) {
      for (const name of Object.keys(env)) {
        if (name.startsWith(prefix)) delete env[name];
      }
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env,
      detached: ownsProcessGroup,
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    let forceKill: NodeJS.Timeout | undefined;
    const signalProcessTree = (signal: NodeJS.Signals) => {
      if (!child.pid) return;
      if (ownsProcessGroup) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
          // The group may already be gone; fall back to the direct child.
        }
      }
      try {
        child.kill(signal);
      } catch {
        // A concurrently exiting child is already in the desired state.
      }
    };

    const timer =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            settled = true;
            signalProcessTree("SIGTERM");
            forceKill = setTimeout(() => signalProcessTree("SIGKILL"), 1_000).unref();
            child.stdout.destroy();
            child.stderr.destroy();
            child.unref();
            reject(new CommandTimeoutError(options.timeoutMs!));
          }, options.timeoutMs)
        : undefined;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(error);
    });

    child.on("close", (code) => {
      if (forceKill && !ownsProcessGroup) clearTimeout(forceKill);
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
  });
}
