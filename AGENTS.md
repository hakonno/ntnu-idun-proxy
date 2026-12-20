# AGENTS.md

These instructions apply only to setting up and troubleshooting `ntnu-idun-proxy`. Preserve the user’s existing workflow, agent instructions and preferences.

## Setup guidance

- Introduce the tool as **Unofficial IDUN Proxy**, an independent community project. The terminal command is still `idun`. The CLI has no separate app window and never installs a service on its own.
- Check whether this is a personal computer or a shared environment before recommending a local service. On shared lab machines and login nodes, suggest administrator-approved direct access. A loopback port is shared across local processes.
- Use `idun update` only with a native version that lists it in `idun help`. This contacts GitHub for release information and installs nothing. Automatic notifications are opt-in. The stable `Code:` field reports a local file comparison only.
- For a connection problem, identify the installed command and version first. Run its `status` once and follow the [troubleshooting table](README.md#why-cant-i-connect). Distinguish client configuration, the local proxy, network access and upstream responses. Ask before changing settings or restarting a service. If the user wants to report a bug, draft a minimal, redacted report and get approval before posting it publicly.

- Start with what the user wants to do. For browser chat alone, offer [NTNU’s web chat](https://chat.hpc.ntnu.no) and skip local setup unless requested. For a script, no coding assistant is required.
- Reuse the user’s preferred app. If they are unsure, offer [OpenCode](https://opencode.ai/product) as a desktop or terminal app, or [Cline](https://docs.cline.bot/getting-started/installing-cline) if they use VS Code. Explain what is missing and ask before installing anything.
- Keep explanations concise and adapt to the user’s preferences. Give step-by-step guidance when requested. Keep passwords and keys out of chat.
- After step 7, show them how to select IDUN in their chosen app and try a harmless test message, or how to run a minimal example for a script. Distinguish a working proxy from a verified client connection.

## Safety & Boundaries
- **INVENTORY FIRST:** Run step 0 below and show the user the result before changing anything.
- **ASK FIRST:** Ask before downloading or installing software, stopping or restarting a service, or changing settings. Before modifying `~/.ssh/config`, shell profiles (`~/.zshrc`, `~/.bashrc`, Windows env), OpenCode/editor configs, or installing a background LaunchAgent/startup task, show the exact planned change (as a diff) and ask for confirmation. Back up every file you change first (`cp file file.bak-<date>`).
- **NEVER upgrade, downgrade, reinstall or migrate** a tool the user already has (OpenCode, Node, VS Code extensions, …), or rewrite a config into a newer format, without first explaining the consequences (other tools, projects or versions that use the same install or config file) and getting a clear yes.
- **NEVER:** Ask the user to paste their IDUN API key into chat, print it, write it into any git-tracked file, or copy private SSH keys between machines.

## Setup Workflow

### 0. Inventory before change (read-only)
Collect, then show the user one short table of what exists, what is missing and what you propose to change:
- **System:** OS and version, shell and whether this is a personal machine. For a new source build compare the installed Go version with [go.mod](go.mod). Set `GOTOOLCHAIN=local` for both the version check and the build, as in the [build instructions](docs/migration.md#build-from-this-checkout). Even `go version` can otherwise download a newer compiler inside the project. Go is only needed at build time. Check `node -v` for the fallback only. Prefer a supported LTS such as 22 or 24. Do not install a compiler or another runtime just to inspect a working setup.
- **Existing proxy:** Locate every `idun` on PATH (`type -a idun` or PowerShell `Get-Command idun -All`). Inspect targets before running the trusted command's `--version`. Check for an existing clone, ZIP install, shortcut, service or app preview. Inspect the listener on the configured port (default `127.0.0.1:18443`), the next port reserved for SSH and relevant service definitions. Never print credentials or dump the contents of `~/.idun-tunnel`.
- **Chosen client:** Check only relevant apps and their versions, including CLI and desktop variants if they share settings. A script can use the endpoint directly. Ask which client to use if unclear.
- **Their configs and formats:** e.g. OpenCode `~/.config/opencode/opencode.json` uses either the 1.x format (`provider`, `npm`, `options`) or the 2.x format (`providers`, `package`, `settings`). OpenCode 1.x rejects the 2.x format, while 2.x still reads 1.x files; if both versions share the file (common: 1.x CLI on PATH + 2.x desktop app), keep or write the 1.x format.
- **Off-campus access without VPN only:** Check `ssh -V`, whether `~/.ssh/config` already defines the intended alias, and whether an appropriate key exists. Skip steps 1 and 2 when direct access is enough.
- **API key:** whether `IDUN_API_KEY` is set or a key file exists (test presence only, e.g. `[ -n "$IDUN_API_KEY" ] && echo set`; never print it).

Only run the steps below that are missing.

### 1. Student or employee
Ask whether the user is a student or an employee: students use `login.stud.ntnu.no`, employees `login.ansatt.ntnu.no`. Ask for their NTNU username if it is not already in `~/.ssh/config`.

### 2. SSH access to NTNU (for off-campus use)
- If `~/.ssh/id_ed25519_ntnu` does not exist, offer to [generate it using step 3](README.md#quick-manual-setup) and guide the user to authorize its public key (requires their NTNU password once, typed by the user in their own terminal):
  - **macOS/Linux:** `ssh-copy-id -i ~/.ssh/id_ed25519_ntnu.pub <user>@<login-host>`
  - **Windows (PowerShell):** `Get-Content "$env:USERPROFILE\.ssh\id_ed25519_ntnu.pub" | ssh <user>@<login-host> "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"`
- **Host alias:** If there is no `Host ntnu` block, add one (`Hostname <login-host>`, `User <user>`, `IdentityFile ~/.ssh/id_ed25519_ntnu`, `IdentitiesOnly yes`, `ServerAliveInterval 30`, `ServerAliveCountMax 3`, `ExitOnForwardFailure yes`). If `Host ntnu` already exists and works for NTNU login, reuse it. If it exists but is used for something else, do **not** edit it: add `Host ntnu-idun` instead and set `IDUN_SSH_HOST=ntnu-idun` wherever the proxy runs (shell profile and the always-on service).
- Verify with `ssh -o BatchMode=yes <alias> echo OK`. *(If the user sets a passphrase on the key, remind them to load it into `ssh-agent` so `BatchMode=yes` works.)*
- Do not retry failed SSH logins in a loop: each attempt is a real login on NTNU's shared login nodes. Check the network connection, the username, that the key is authorized and that its passphrase is loaded in `ssh-agent`, then test once more.

### 3. API key
Reuse the user's existing key setup. The OpenCode path below is a client-specific example. For a script or another client, use its preferred secret store or the [temporary terminal setup](README.md#quick-manual-setup). Do not create OpenCode directories or persist a key for an unrelated client.

Ask if the user already has an IDUN API key.
- **If not yet:** Remind them to read and follow NTNU's official guidelines at `https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/` first, then give them `https://ai.hpc.ntnu.no/api-key` to request a key (it arrives by NTNU email after a while). Offer to finish setting up SSH and the proxy now so everything is ready once the email arrives.
- **Once they have it:** Let the user store it themselves; never ask them to paste it in chat. Give them a command to run in their own terminal (input is hidden and stays out of shell history):
  - **macOS/Linux (bash or zsh):** `( umask 077; mkdir -p ~/.local/share/opencode; printf 'IDUN API key: '; read -rs k; echo; printf '%s' "$k" > ~/.local/share/opencode/idun.key && chmod 600 ~/.local/share/opencode/idun.key )`
  - **Windows (PowerShell):** `$s = Read-Host 'IDUN API key' -AsSecureString; $k = [Net.NetworkCredential]::new('', $s).Password; [Environment]::SetEnvironmentVariable('IDUN_API_KEY', $k, 'User'); $env:IDUN_API_KEY = $k; Remove-Variable s, k`

  On macOS/Linux, point tools at that file: OpenCode `{file:~/.local/share/opencode/idun.key}`, and `IDUN_API_KEY_FILE=~/.local/share/opencode/idun.key` for `idun status` / `idun models`. An `IDUN_API_KEY` env var also works. *(macOS gotcha: GUI apps launched from Dock/Spotlight do not inherit `~/.zshrc`, so prefer the key file for OpenCode. The proxy itself forwards the client's `Authorization` header and needs no key.)*

### 4. Install `idun` command
- **Existing users:** Reuse the current installation. Never assume that a newer download is the command on PATH or the file used by a service. If the user asks to switch, [test on another port, back up the old launcher and plan rollback](docs/migration.md#try-it-alongside-node) before changing the active port. Keep the same startup mode.
- **New users:** Recommend Go. Use the [latest stable release](https://github.com/hakonno/ntnu-idun-proxy/releases/latest) and its matching setup instructions. Reuse a matching local source folder or get the release ZIP with permission. No clone is required. Follow [the build instructions](docs/migration.md#build-from-this-checkout) in a fresh directory. Verify the executable's version against the release. Do not distribute or install test builds. If Go is missing and a supported Node.js LTS is available, offer the bundled Node fallback before installing another tool.
- **Go command:** Use the explicit path or [install on the user's PATH](docs/migration.md#first-run). On macOS/Linux use the single `bin/idun` executable. On Windows use `bin\idun.exe` directly. Never overwrite an existing shortcut, including a dangling symlink.
- **Node fallback only:** Keep the full release folder. Run `node idun-proxy.mjs` from there. For a shortcut on macOS/Linux, make the script executable and symlink it as `~/.local/bin/idun`. On Windows use an `idun.cmd` on the user PATH containing `@echo off` and `node "<abs-path>\idun-proxy.mjs" %*` on separate lines.

### 5. Optional always-on proxy
Let the user choose; explain both before asking:
- **On demand (default, no service):** `idun on` starts the proxy, `idun off` stops it, and it stops by itself after `IDUN_IDLE_HOURS` (3) idle hours. Tools fail until the user runs `idun on` again, for example after a reboot.
- **Always on (service at login):** `127.0.0.1:18443` is always ready (~0% CPU idle; direct on campus, on-demand SSH off campus; only the tunnel closes when idle). In return `idun off` refuses to stop it; the user stops it through the service (`idun off` prints how) or with `idun off --force` until the service starts it again.

Only change or add a login service with explicit approval. [Reuse any existing service](docs/migration.md#existing-login-services). For Go, run the absolute path to the executable with the single argument `proxy`. For Node, run the absolute path to Node with the absolute script path and `proxy`. Preserve custom ports and SSH aliases. Keep client API keys out of service definitions.

- **macOS:** LaunchAgent (`~/Library/LaunchAgents/...plist`).
- **Linux:** systemd user service (`~/.config/systemd/user/idun-proxy.service`).
- **Windows:** Scheduled Task at logon. Start `idun.exe` (or `node.exe` for the fallback) directly. Avoid wrappers such as `cmd`, `conhost` or PowerShell, which can leave the proxy running when Task Scheduler ends the wrapper. Preserve the existing logon type. Explain [console and network limitations](docs/migration.md#existing-login-services) before setting up a new task.

### 6. Configure client or use case
Use the chosen client or the local endpoint (`http://127.0.0.1:18443/v1`) for scripts. For OpenCode, **merge** only the `idun` provider block into existing configs, in the format that file already uses (1.x `provider`/`npm`/`options` if any 1.x is installed or the file uses it; 2.x `providers`/`package`/`settings` only if the file already uses 2.x and only 2.x is installed). Never overwrite the file, and never change the user's existing `model` / `small_model` without asking. `examples/opencode.json` is in the 1.x format that both OpenCode 1.x and 2.x read. Before copying model IDs, run `idun models --opencode` for live entries with known profiles. Show the proposed diff and preserve custom entries. Read `docs/clients.md` for client-specific setup/gotchas, or `docs/use-cases.md` for Python/RAG/OCR examples and NTNU usage limits.

### 7. Verify
Run `idun on` for a new on-demand proxy or `idun status` for a running instance. Read the output even when the exit code is zero. Look for `IDUN proxy: on`, `Route: direct` or `Route: ssh-tunnel` and `Proxy API: OK`. HTTP 401 means the endpoint answered but the key is missing or rejected. Do not claim success yet. If the listener is unknown, identify it before connecting a client. Follow any `Detail` and `Tip` lines.

`Code: OUTDATED` means the running code differs from the file on disk. With `Code: unknown`, the comparison could not be verified. Check the actual shortcut and service targets. Ask before restarting through the original command or service manager. Help the user check one request from their chosen client. Keep secrets out of chat and reports.

### Reading `idun status` (stable output)
From 0.4.0 on (through 0.x), agents and scripts can rely on this: match a known key at the start of a line, split at the first colon, trim the whitespace, and read the first word of the value. Only the keys and first words below (including their punctuation) are stable; everything after the first word is for people and may change. Ignore keys you do not know, and expect any line except `IDUN proxy:` to be missing.

| Key | First word of the value |
| --- | --- |
| `IDUN proxy:` | `on` (then `(pid N, 127.0.0.1:PORT` and, when known, `, always-on` or `, on-demand)`), `off`, or `unknown` (another process holds the port, so nothing was sent to it) |
| `Code:` | `current`, `OUTDATED:` or `unknown` (only while the proxy is on) |
| `Route:` | `direct`, `ssh-tunnel` or `unknown`: the route this status check's request was sent through, also when it failed with HTTP 502/503. Missing when the proxy is off, belongs to another process, or `Proxy API` is `failed` |
| `Proxy API:` | `OK` (HTTP 200; then `(N models)`, or `(no model list)`; use `idun models` to check the list), `HTTP` (then the status code) or `failed` (no answer at all) |
| `Direct API:` | `OK`, `reachable` or `unreachable` (only while the proxy is off) |
| `Detail:` | optional free text: the proxy's own error message after `Proxy API: HTTP ...` |
| `Tip:` | optional free text: a suggested next step |

A status check that completes exits 0, even when IDUN cannot be reached: read the lines above. Invalid settings (such as a bad `IDUN_LOCAL_PORT`) exit non-zero. Commands that fail (`on` when the proxy cannot start, `off`, `restart`, `models`, unknown commands) write the reason to stderr and exit non-zero.
