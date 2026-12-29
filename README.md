# pi-config

My [pi](https://github.com/earendil-works/pi) agent config. It lives in `~/.pi/agent`.

## Set up

Requires `bun`, `git`, and `bash` (Linux or macOS).

```sh
curl -fsSL https://raw.githubusercontent.com/smb374/pi-config/main/install.sh | bash
```

`install.sh` downloads `scripts/setup.ts` and runs it with bun. `setup.ts` does the following:

1. Clones the `main` branch into `~/.pi/agent`, or switches to it and pulls if the clone exists. Set `PI_CONFIG_REPO` to use another remote.
2. Installs `@earendil-works/pi-coding-agent` globally with `bun add -g` if `pi` is missing.
3. Renders `templates/settings.json.mustache` into `settings.json`. It prompts for each field declared in a `{{! key: description | default=value }}` comment, prefilled from the current `settings.json`. Template keys win; keys you or pi added survive. Pass `--values values.json` to skip prompts.
4. Installs [codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) to `~/.local/bin` if it is missing (asks before running the official installer). It passes `--skip-config`, so the installer configures no agents; `extensions/cbmem/index.ts` connects it to pi. On Linux, it also installs and enables `cbmem.socket` / `cbmem@.service` under `~/.config/systemd/user` so sandboxed Pi sessions reach the host server over `$XDG_RUNTIME_DIR/cbmem.sock`.
5. Installs the portable skills of [smb374/agent-skills](https://github.com/smb374/agent-skills) to `~/.agents/skills` if `~/.agents/skills/handoff/scripts/fill.py` is missing (asks before running its installer). Without `npx`, it passes `--no-vendor` and skips the vendor skills. To update the skills, run the agent-skills installer yourself with `--force`.
6. Installs [Worktrunk](https://worktrunk.dev) (`wt`) to `~/.local/bin` if `wt` is missing (asks first). Run `wt config shell install` yourself if you want `wt switch` to change directories.
7. Installs [dcg](https://dcg-tool.com) to `~/.local/bin` if `dcg` is missing (asks first, passing `--no-configure --verify` so `extensions/dcg/index.ts` wires it into pi) and seeds `~/.config/dcg/config.toml` from `templates/dcg.config.toml` if missing. Run `dcg install` yourself if you want hooks for other coding agents.
8. On Linux, installs [sandbox-run](https://github.com/smb374/sandbox-run) if `sandbox-run` is missing (asks first), which installs native [landstrip](https://github.com/landstrip/landstrip) (SHA-256 verified), `~/.local/bin/sandbox-run`, `~/.local/bin/pi`, and `~/.config/landstrip/{base,pi}.json` so `pi` runs sandboxed by default (pass `--no-sandbox` for unsandboxed runs, `--rw DIR`, `--containers`).

Then start `pi` and log in with `/login`. Edit `enabledModels` (`provider/model` list) in `settings.json` by hand; see `extensions/loopback-mcp/README.md` for `loopbackMcp`.

Rerun the install command (or `just setup`) to update. Develop with `just` (`just --list`); `just check` runs format, lint, typecheck, and tests. Install dev dependencies with `bun install`.

The template lists pi packages without versions, so a fresh install gets the latest of each. Setup does not upgrade installed packages; run `pi update --extensions` for that. Read the `@gotgenes/pi-permission-system` changelog after an update, because its major versions change how rules match.

`extensions/footer/` replaces pi's footer. Do not add packages that set their own footer (for example `@yorch/pi-statusbar`), or one will override the other. Do not add `footer` to the pi-slate surfaces in `pi-slate.json` for the same reason.

## Sandbox

On Linux, setup installs [sandbox-run](https://github.com/smb374/sandbox-run) (`~/.local/bin/pi` and `~/.local/bin/sandbox-run`; make sure `~/.local/bin` precedes `~/.bun/bin` on `PATH`). Running `pi` uses `landstrip` with `~/.config/landstrip/base.json`, `pi.json`, and `local.json` (if present, for per-machine overrides):

```sh
pi                              # sandboxed Pi session (all normal pi flags work)
pi --rw ../other-repo           # grant write access to an extra directory
pi --ro /some/dir               # grant read access to an extra directory
pi --containers                 # expose podman/docker container sockets
pi --sandbox-policy extra.json  # merge an extra landstrip policy file
pi --sandbox-log denials.jsonl  # write landstrip denial reports to a JSONL file
pi --no-sandbox                 # bypass landstrip (e.g. when editing ~/.pi/agent)
```

Use `sandbox-run` for other coding agents or commands with the shared `base.json` policy (see [smb374/sandbox-run](https://github.com/smb374/sandbox-run) for full usage):

```sh
sandbox-run -- claude
sandbox-run --rw ../shared-lib -- codex
```

## Layout

| Path                                                      | What it does                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `install.sh`                                              | Downloads `scripts/setup.ts` and runs it with bun.                                                                                                                                                                                                                                                                       |
| `scripts/`                                                | `setup.ts` installer and its tests.                                                                                                                                                                                                                                                                                      |
| `templates/`                                              | Starter config templates (`settings.json.mustache`, `dcg.config.toml`, `systemd/cbmem.{socket,@.service}`) applied by `scripts/setup.ts`.                                                                                                                                                                                |
| `AGENTS.md`                                               | Global rules for the agent.                                                                                                                                                                                                                                                                                              |
| `agents/`                                                 | Subagent definitions.                                                                                                                                                                                                                                                                                                    |
| `profiles/`                                               | Model profiles for subagents (`/subagents:profile:use <name>`).                                                                                                                                                                                                                                                          |
| `extensions/`                                             | Local extensions: `footer/` (two-line ASCII footer), `ask/` (`ask_user_question`), `cbmem/` (the `cbmem` code-graph tool over codebase-memory-mcp), `dcg/` (fail-closed destructive-command guard for `bash` and `bg_run` via `dcg`), `exec/` (shell-free program runner, opt-in), `jev-gate/` (Jev authorizer for bash asks; test: `bun test extensions/jev-gate`), `subagent-profiles/` (`/subagents:profile:use`), `loopback-mcp/` (see its README). |
| `skills/`                                                 | Skills that need Pi agents or tools. The portable skills (for example `handoff`, `to-impl-plan`, `codebase-memory`, `ponytail`, `tdd`) come from [smb374/agent-skills](https://github.com/smb374/agent-skills) in `~/.agents/skills` (setup step 5). |
| `mcp.json`                                                | MCP servers.                                                                                                                                                                                                                                                                                                             |
| `subagents.json`                                          | pi-subagents settings.                                                                                                                                                                                                                                                                                                   |
| `pi-vcc-config.json`                                      | Settings for pi-vcc.                                                                                                                                                                                                                                                                                                     |
| `pi-slate.json`                                           | Settings for pi-slate: surfaces (`header`, `editor`, `sidebar`, `tool-cards`, `transcript`) and shortcuts. Pick themes with `/theme`.                                                                                                                                                                                                            |
| `package.json`, `tsconfig.json`, `biome.json`, `justfile` | Dev tooling only (biome, typecheck, `bun test`); pi does not read them.                                                                                                                                                                                                                                                  |
| `flake.nix`                                               | Nix dev shell (flake-parts) for binaries the config needs: `nix develop`.                                                                                                                                                                                                                         |
| `extensions/pi-permission-system/config.json`             | Tool permission rules.                                                                                                                                                                                                                                                                                                   |

Git ignores secrets and local state: `settings.json`, `auth.json`, `.env`, `sessions/`, and `mcp*` (except `mcp.json`).
