# Codex + Hermes Team

**English** · [Русский](README.ru.md) · [Quick start](#quick-start) · [Upgrade](#upgrading-an-existing-installation) · [Troubleshooting](#troubleshooting)

[![Repository checks](https://github.com/AlekseiUL/codex-plus-hermes-team/actions/workflows/repository-quality.yml/badge.svg?branch=main)](https://github.com/AlekseiUL/codex-plus-hermes-team/actions/workflows/repository-quality.yml)
[![Dependency audit](https://github.com/AlekseiUL/codex-plus-hermes-team/actions/workflows/dependency-audit.yml/badge.svg?branch=main)](https://github.com/AlekseiUL/codex-plus-hermes-team/actions/workflows/dependency-audit.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![Codex + Hermes Team](docs/assets/codex-plus-hermes-team-cover.jpg)

**Ask your Hermes specialists a question from the chat where you already work.** This local MCP server connects Codex, Claude Code, Cursor and other MCP clients to your [Hermes Agent](https://hermes-agent.nousresearch.com/docs) profiles.

**Whose agents respond?** The bridge runs the Hermes installation you configure on your machine. It ships with sample profile names and no credentials. Installing it gives you no access to the author’s agents, files or memory. Your own Hermes settings determine which model providers and integrations receive requests.

> Ask my reviewer to read the project plan and the documents it links to. Find one assumption that could delay the release. Quote the file and section. Use read-only mode and leave the files unchanged.

Your assistant can select a profile, ask for a second opinion and bring the findings back into the same conversation. Each specialist keeps its own Hermes configuration, skills and memory. For longer work, the bridge can create a task on an existing Hermes Kanban board and retrieve the result later.

## What's new in 0.1.1

A specialist reading several linked files needs a turn to answer after the last lookup. Direct `read_only` requests now use up to **16 Hermes turns**. Policies that allow actions get **4 turns**. An early stop, empty reply or interrupted process produces an error. The bridge never resubmits the consultation automatically.

In a live test, a profile read six linked files in sequence and returned the correct value on turn seven. The limit is a ceiling. Short questions can finish earlier.

## Quick start

You need Node.js 24 LTS, a local Hermes installation with at least one working profile and an MCP client that supports stdio. Run the bridge where Hermes and the files it needs are available. The examples use a profile named `reviewer`. Replace it with a name from your own list.

### 1. Install and identify a profile

```bash
node --version
hermes --version
hermes profile list
npm install -g github:AlekseiUL/codex-plus-hermes-team
codex-plus-hermes-team init-config
```

The last command creates `~/.codex-plus-hermes-team/team.yaml` and refuses to overwrite an existing file. The [starter configuration](examples/team.yaml) uses example names. Editing the list does not create Hermes profiles.

### 2. Configure one specialist

Start with one known profile and leave Kanban off. Replace the sample entries in `team.yaml` with your own settings.

```yaml
hermes:
  command: hermes
discovery:
  enabled: false
agents:
  - profile: reviewer
    role: review
    description: Checks project plans against sources and identifies missing tests.
    capabilities: [review, evidence, testing]
safety:
  defaultSideEffectPolicy: advice_only
kanban:
  enabled: false
```

Run `codex-plus-hermes-team doctor`. Check `ok`, the actual profile in `activeAgents` and `hermes.readOnlyMaxTurns` equal to `16`. This tests the command and configuration. The next step tests a real answer.

If the MCP client has a different PATH, set `hermes.command` to the absolute executable path. On Windows a typical path is `D:/tools/hermes-agent/.venv/Scripts/hermes.exe`. Use an executable that works from the same account as the bridge.

### 3. Connect your client

For Codex, add this section to your Codex configuration file.

```toml
[mcp_servers.hermes-team]
command = "codex-plus-hermes-team"
```

With a custom config location, add the environment section in the [Codex example](examples/codex-config.example.toml). For Claude Code or another JSON-based client, adapt [the JSON example](examples/claude-code-config.example.json). The server reads `CODEX_PLUS_HERMES_TEAM_CONFIG` if set. Use an absolute path.

Reconnect the MCP client. You can also give it the [Hermes Team skill](skills/hermes-team/SKILL.md) for guidance on choosing a specialist and checking the result.

### 4. Check a real reply

Ask in your normal chat, replacing `reviewer` with the profile you configured.

> Call hermes_team_health and hermes_team_list_agents. Then call hermes_team_ask_agent with profile reviewer and sideEffectPolicy advice_only. Ask it to reply only TEAM_OK. Tell me what it actually returned.

A reply of `TEAM_OK` confirms the round trip. To check file access separately, ask the same profile to read the first heading of an allowed file using `read_only` and compare the answer to the file. A live consultation may consume model quota.

## Upgrading an existing installation

1. Keep your existing `team.yaml`. For a global GitHub install, rerun `npm install -g github:AlekseiUL/codex-plus-hermes-team`. For a source install, update the checkout and run `npm ci` and `npm run build`.
2. Make sure the requested profile is enabled in `agents` or appears in discovery. Check that `hermes chat --help` lists `-Q`, `--max-turns`, `--source` and `-q` before using tools.
3. Reconnect the MCP server in your client. An already running process can keep the old code. Verify `readOnlyMaxTurns: 16` in **the client's** `hermes_team_health` result.
4. Existing CLI-only installations retain `--oneshot` for advice. To have Hermes verify that model tools are disabled, configure the optional SDK below.

## Advice and permissions

| Policy | Direct consultation |
| --- | --- |
| `advice_only` | Default. Ask for advice without actions. See the two modes below. |
| `read_only` | Inspect allowed files or search, up to 16 turns. |
| `local_files_allowed` | Make specifically requested local changes, up to 4 turns. |
| `external_side_effects_need_approval` | Prepare an action and request approval before execution, up to 4 turns. |
| `external_side_effects_allowed` | Only carry out expressly authorized actions, up to 4 turns. |

**CLI advice** uses the existing Hermes `--oneshot` path. In this mode the instruction to avoid tools is part of the prompt.

**Verified advice** is optional. In the existing `hermes` section, set the absolute paths to the launcher and Python interpreter of the same trusted Hermes source installation. Replace the example paths.

```yaml
hermes:
  command: /opt/hermes/.hermes/bin/hermes
  sdkPython: /opt/hermes/.venv/bin/python
```

Check for `adviceMode: "sdk"` in health and `zeroToolsVerified: true` on the actual reply. The adapter checks the tool list before and after the call. If verification fails, the bridge stops. It never retries the request through a tool-enabled CLI.

The policies guide the model. Enforce file and network access through the profile and operating system. The SDK check covers model tools only. Direct calls and discovery clear inherited profile, home, approval and Kanban worker variables. If you use a custom Hermes home, check the active profile list before sharing data. The bridge uses local stdio. Hermes can still contact a model provider or use configured integrations. Keep private paths, profiles, credentials, sessions and logs out of Git. Read the [privacy guide](docs/security.md) and [security policy](SECURITY.md).

## Tools and examples

| What you want | MCP tool |
| --- | --- |
| Check the running bridge and list profiles | `hermes_team_health`, `hermes_team_list_agents` |
| Choose a specialist and see why | `hermes_team_route` |
| Ask profiles to explain their roles | `hermes_team_inspect_agent`, `hermes_team_discover_roles` |
| Ask one specialist or compare several perspectives | `hermes_team_ask_agent`, `hermes_team_ask_panel` |
| Create, inspect and collect a durable task | `hermes_team_create_task`, `hermes_team_get_task`, `hermes_team_collect_result` |

- **Compare opinions.** “Ask the architect and reviewer to evaluate this plan. Show where they disagree and which evidence would resolve it.”
- **Track longer work.** Enable Kanban only after configuring the correct board and worker in Hermes. Ask the assistant to create one task, keep its ID and retrieve its status and result. A created card confirms registration. Check the run and output before relying on completion.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Health succeeds but the agent cannot answer | Verify the profile name, provider access and quota. Try the short reply test. |
| Health lacks `readOnlyMaxTurns` | Check the executable path in the client and reconnect the server. |
| `HERMES_INCOMPLETE` or `HERMES_FAILED` | If there is a session ID, find its `Turn ended: reason` in the local Hermes log. A turn limit and a provider failure can share an exit code. |
| `HERMES_EMPTY_REPLY` or `HERMES_INTERRUPTED` | Check whether any action already ran before submitting another request. |
| SDK verification fails | Check the two absolute paths and SDK compatibility. Keep the requested permissions unchanged. |

Direct consultations have a ten-minute upper bound. The configured timeout, the caller or the MCP client can stop a request sooner.

## Development

```bash
git clone https://github.com/AlekseiUL/codex-plus-hermes-team.git
cd codex-plus-hermes-team
npm ci
npm test
npm run typecheck
npm run build
python3 -B -m unittest discover -s tests -p 'test_advice*.py'
npm pack --dry-run
```

Use `npm install -g .` to run your local build. The automated tests use synthetic data. [Architecture](docs/architecture.md) · [Roadmap](docs/roadmap.md) · [Product strategy](docs/product-strategy.md) · [Research notes](docs/market-research.md)

## Author and community

Maintained by **Aleksei Ulianov / Sprut_AI**. [Original repository](https://github.com/AlekseiUL/codex-plus-hermes-team) · [MIT license](LICENSE) · [Attribution](NOTICE.md)

- [YouTube — Aleksei Ulianov](https://youtube.com/@alekseiulianov) — project walkthroughs
- [Sprut AI on Telegram](https://t.me/Sprut_AI) — experiments, tools and updates
- [Community chat](https://t.me/+eH-qNIDmud8zNDZi) — questions and discussion
- [AI Операционка](https://t.me/tribute/app?startapp=sJyg) — practical guides, working files and project breakdowns
