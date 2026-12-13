import { basename, dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { BridgeConfig, TeamAgent, AskAgentInput, AskAgentResult, SideEffectPolicy } from "../types.js";
import { runCommand } from "../command.js";
import { describeSideEffectPolicy, resolveSideEffectPolicy } from "../policy.js";
import { getConfiguredAgent } from "../registry.js";

type ProfileListRow = {
  profile: string;
  model?: string | undefined;
  gateway?: string | undefined;
};

const SDK_DEFAULT_TIMEOUT_MS = 300_000;
const DIRECT_ASK_MAX_TIMEOUT_MS = 600_000;
// A read can need several dependent lookups before the final response.
const READ_ONLY_MAX_TURNS = 16;
const ACTION_MAX_TURNS = 4;
const CONSULT_ENV = {
  unsetEnv: [
    "HERMES_PROFILE",
    "HERMES_PROFILE_NAME",
    "HERMES_HOME",
    "HERMES_YOLO_MODE",
    "HERMES_ACCEPT_HOOKS",
  ],
  unsetEnvPrefixes: ["HERMES_KANBAN_"]
};

const adviceReceipt = z.object({ text: z.string().trim().min(1), zeroToolsVerified: z.literal(true) });

export class HermesCliProvider {
  constructor(private readonly config: BridgeConfig) {}

  async health() {
    const result = await runCommand(this.config.hermes.command, ["--version"], {
      ...CONSULT_ENV,
      cwd: this.config.hermes.defaultCwd,
      timeoutMs: 15_000
    });

    return {
      ok: result.code === 0,
      readOnlyMaxTurns: READ_ONLY_MAX_TURNS,
      adviceMode: this.config.hermes.sdkPython ? "sdk" : "oneshot",
      command: this.config.hermes.command,
      version: result.stdout.trim() || result.stderr.trim(),
      stderr: result.stderr.trim() || undefined
    };
  }

  async discoverAgents(): Promise<TeamAgent[]> {
    if (!this.config.discovery.enabled) {
      return [];
    }

    const result = await runCommand(this.config.hermes.command, ["profile", "list"], {
      ...CONSULT_ENV,
      cwd: this.config.hermes.defaultCwd,
      timeoutMs: 30_000
    });

    if (result.code !== 0) {
      return [];
    }

    return parseProfileList(result.stdout)
      .filter((row) => this.shouldIncludeProfile(row))
      .map((row) => ({
        profile: row.profile,
        displayName: row.profile,
        role: "hermes_profile",
        description: row.gateway ? `Hermes profile (${row.gateway})` : "Hermes profile",
        capabilities: [],
        disabled: false,
        metadata: {
          model: row.model,
          gateway: row.gateway,
          source: "hermes profile list"
        }
      }));
  }

  async askAgent(input: AskAgentInput): Promise<AskAgentResult> {
    if (this.config.agents.some(agent => agent.disabled && agent.profile.toLowerCase() === input.profile.toLowerCase())) {
      throw new Error("Disabled Hermes profile.");
    }
    const agent = getConfiguredAgent(this.config, input.profile)
      ?? (await this.discoverAgents()).find(item => item.profile === input.profile);
    if (!agent) throw new Error("Unknown Hermes profile. Check the configured and discovered team.");
    const cwd = input.cwd ?? agent.cwd ?? this.config.hermes.defaultCwd;
    const toolsets = input.toolsets ?? agent.toolsets ?? this.config.hermes.defaultToolsets;
    const sideEffectPolicy = resolveSideEffectPolicy(
      input.sideEffectPolicy,
      this.config.safety.defaultSideEffectPolicy
    );
    const prompt = buildSpecialistPrompt(input.profile, input.prompt, sideEffectPolicy);

    const { command, profileFlag, sdkPython } = this.config.hermes;
    const advice = sideEffectPolicy === "advice_only";
    const defaultTimeout = advice && sdkPython
      ? Math.min(this.config.hermes.timeoutMs, SDK_DEFAULT_TIMEOUT_MS)
      : this.config.hermes.timeoutMs;
    const timeoutMs = Math.min(input.timeoutMs ?? defaultTimeout, DIRECT_ASK_MAX_TIMEOUT_MS);
    const options = { cwd, timeoutMs, ...CONSULT_ENV };

    if (advice && sdkPython) {
      if (!isAbsolute(sdkPython)) throw new Error("ADVICE_SDK_INVALID_PATH: configure an absolute hermes.sdkPython.");
      const adapter = fileURLToPath(new URL("../../adapters/hermes_advice.py", import.meta.url));
      // Hermes may re-exec Python. Bind the same checkout on both sides of that boundary.
      const bin = dirname(command);
      const env = dirname(bin);
      const sourceArgs = isAbsolute(command) && ["bin", "scripts"].includes(basename(bin).toLowerCase())
        && [".hermes", ".venv"].includes(basename(env)) ? ["--runtime-root", dirname(env)] : [];
      const seconds = Math.max(1, Math.floor(timeoutMs / 1000) - 20);
      const result = await runCommand(sdkPython, [
        "-I", adapter, "--profile", input.profile, "--prompt", prompt, "--seconds", String(seconds), ...sourceArgs
      ], options);
      const receipt = adviceReceipt.safeParse(safeJson(result.stdout));
      if (result.code !== 0 || !receipt.success) {
        throw new Error("ADVICE_SDK_FAILED: no verified zero-tool response. No CLI retry.");
      }
      return { profile: input.profile, ...receipt.data, sideEffectPolicy };
    }

    // Preserve the original advice path for CLI-only installations.
    const maxTurns = sideEffectPolicy === "read_only" ? READ_ONLY_MAX_TURNS : ACTION_MAX_TURNS;
    const args = advice ? [
      profileFlag,
      input.profile,
      ...(toolsets.length > 0 ? ["--toolsets", toolsets.join(",")] : []),
      "--oneshot",
      prompt
    ] : [
      profileFlag, input.profile, "chat", "-Q",
      ...(toolsets.length > 0 ? ["-t", toolsets.join(",")] : []),
      "--max-turns", String(maxTurns), "--source", "tool", "-q", prompt
    ];
    const result = await runCommand(command, args, options);
    const text = result.stdout.trim();
    const session = result.stderr.match(/^session_id: ([A-Za-z0-9_-]{1,128})\s*$/m)?.[1];
    // A partial summary can accompany an unsuccessful exit. Avoid disclosing its contents.
    if (result.code !== 0 || !text) {
      const status = result.code === 0 ? "HERMES_EMPTY_REPLY"
        : result.code === 130 ? "HERMES_INTERRUPTED"
        : ((!advice && result.code === 1 && text) || (advice && result.code === 2))
          ? "HERMES_INCOMPLETE" : "HERMES_FAILED";
      const hint = session ? ` session_id: ${session}. Check the Hermes 'Turn ended: reason' for this session.` : "";
      const budget = advice ? "mode=oneshot" : `max-turns=${maxTurns}`;
      throw new Error(`${status} exit=${result.code ?? "signal"} ${budget}.${hint} No automatic retry.`);
    }

    return { profile: input.profile, text, sideEffectPolicy, stderr: session ? `session_id: ${session}` : undefined };
  }

  async createKanbanTask(input: {
    title: string;
    body: string;
    assignee?: string | undefined;
    parent?: string | undefined;
    priority?: string | undefined;
    workspace?: string | undefined;
    idempotencyKey?: string | undefined;
  }) {
    if (!this.config.kanban.enabled) {
      throw new Error("Kanban support is disabled. Set kanban.enabled: true in the bridge config.");
    }

    const args = [
      ...this.profilePrefixArgs(this.config.kanban.dispatcherProfile),
      "kanban",
      ...(this.config.kanban.board ? ["--board", this.config.kanban.board] : []),
      "create",
      input.title,
      "--body",
      input.body,
      "--workspace",
      input.workspace ?? this.config.kanban.workspace,
      "--created-by",
      this.config.kanban.createdBy,
      "--json",
      ...(input.assignee ? ["--assignee", input.assignee] : []),
      ...(input.parent ? ["--parent", input.parent] : []),
      ...(input.priority ? ["--priority", input.priority] : []),
      ...(input.idempotencyKey ? ["--idempotency-key", input.idempotencyKey] : []),
      ...(this.config.kanban.maxRuntime ? ["--max-runtime", this.config.kanban.maxRuntime] : [])
    ];

    const result = await runCommand(this.config.hermes.command, args, {
      cwd: this.config.hermes.defaultCwd,
      timeoutMs: 30_000
    });

    if (result.code !== 0) {
      throw new Error(`Hermes kanban create failed.\n${result.stderr.trim()}`);
    }

    return safeJson(result.stdout);
  }

  async getKanbanTask(taskId: string) {
    if (!this.config.kanban.enabled) {
      throw new Error("Kanban support is disabled. Set kanban.enabled: true in the bridge config.");
    }

    const args = [
      ...this.profilePrefixArgs(this.config.kanban.dispatcherProfile),
      "kanban",
      ...(this.config.kanban.board ? ["--board", this.config.kanban.board] : []),
      "show",
      taskId,
      "--json"
    ];

    const result = await runCommand(this.config.hermes.command, args, {
      cwd: this.config.hermes.defaultCwd,
      timeoutMs: 30_000
    });

    if (result.code !== 0) {
      throw new Error(`Hermes kanban show failed.\n${result.stderr.trim()}`);
    }

    return safeJson(result.stdout);
  }

  async getKanbanRuns(taskId: string) {
    if (!this.config.kanban.enabled) {
      throw new Error("Kanban support is disabled. Set kanban.enabled: true in the bridge config.");
    }

    const args = [
      ...this.profilePrefixArgs(this.config.kanban.dispatcherProfile),
      "kanban",
      ...(this.config.kanban.board ? ["--board", this.config.kanban.board] : []),
      "runs",
      taskId,
      "--json"
    ];

    const result = await runCommand(this.config.hermes.command, args, {
      cwd: this.config.hermes.defaultCwd,
      timeoutMs: 30_000
    });

    if (result.code !== 0) {
      throw new Error(`Hermes kanban runs failed.\n${result.stderr.trim()}`);
    }

    return safeJson(result.stdout);
  }

  private shouldIncludeProfile(row: ProfileListRow): boolean {
    const prefix = this.config.discovery.profilePrefix;
    if (prefix && !row.profile.startsWith(prefix)) return false;
    if (!this.config.discovery.includeStopped && row.gateway === "stopped") return false;
    return true;
  }

  private profilePrefixArgs(profile?: string) {
    return profile ? [this.config.hermes.profileFlag, profile] : [];
  }
}

export function parseProfileList(output: string): ProfileListRow[] {
  const rows: ProfileListRow[] = [];

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.replace(/[◆│┃┆]/g, " ").trim();
    if (!line || line.startsWith("Profile") || line.startsWith("─")) continue;

    // Long names can leave a single space before the model column.
    const parts = line.split(/\s+/);
    const [profile, model, gateway] = parts;
    if (!profile || !model || !gateway || profile === "Profile") continue;
    if (profile.includes("─")) continue;

    rows.push({ profile, model, gateway });
  }

  return rows;
}

function buildSpecialistPrompt(profile: string, task: string, sideEffectPolicy: SideEffectPolicy) {
  return [
    `You are being consulted through Codex + Hermes Team as Hermes profile \`${profile}\`.`,
    "",
    "Answer as a specialist. Be concise, concrete, and useful to a coding assistant that will synthesize the final answer.",
    `Side-effect policy: ${sideEffectPolicy}`,
    describeSideEffectPolicy(sideEffectPolicy),
    ...(sideEffectPolicy === "advice_only" ? ["Do not save this consultation to durable memory."] : []),
    "If the task needs another specialist, say who should be consulted and why.",
    "",
    "Task:",
    task
  ].join("\n");
}

function safeJson(output: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    return { raw: output.trim() };
  }
}
