# ntnu-idun-proxy

> **Unofficial** community tool (not affiliated with NTNU HPC).

A tiny, zero-dependency Node.js smart proxy for the **NTNU IDUN LLM API** (`https://llm.hpc.ntnu.no/v1`) that works identically on **macOS, Windows, and Linux** — without needing NTNU VPN or `sudo`.

- **On campus (eduroam / NTNU network):** Routes requests **directly** to `https://llm.hpc.ntnu.no` (no SSH tunnel).
- **Off campus (home / café):** Automatically opens an on-demand SSH tunnel via your NTNU login node (`login.stud.ntnu.no` for students, `login.ansatt.ntnu.no` for employees) with TLS/SNI verification. With `idun on`, the proxy stops after 3 hours idle; with `idun proxy` (e.g. macOS LaunchAgent), only the SSH tunnel closes while the lightweight proxy keeps listening.
- **One `baseURL` everywhere:** Point OpenCode, Cline, Kilo Code, Roo Code, Continue, Zed, Aider, or any local OpenAI-compatible client to `http://127.0.0.1:18443/v1` (check available model IDs anytime via `GET /v1/models`).

## How it works

| Where you are | Route (`idun status`) | What the proxy does |
| --- | --- | --- |
| NTNU network (eduroam, cable) or NTNU VPN | `direct` | HTTPS straight to `llm.hpc.ntnu.no` |
| Anywhere else | `ssh-tunnel` | Opens one SSH port forward (`ssh -N`, no remote commands) through your NTNU login node, and closes it after 3 h idle |
| SSH login fails | — | Answers with a JSON `503` + `Retry-After` and a fix hint instead of retrying: 5 s doubling up to 5 min, 15 min for auth errors, so NTNU's login nodes are never hammered |

What it does on the network and your disk:
- It only connects to `llm.hpc.ntnu.no`, plus your SSH login host when off campus. It has no telemetry.
- It does not store your API key. It forwards the `Authorization` header your client sends.
- It only listens on `127.0.0.1`.
- `~/.idun-tunnel/tunnel.log` holds status lines only, never prompts or keys. It is rotated at 1 MB.

## Set up with your AI agent

> **Note:** This requires a **local AI coding agent with terminal access** (such as Claude Code, Codex CLI, OpenCode, Cursor, Windsurf, Cline/Roo Code, or Antigravity). A standard web chat (e.g. ChatGPT.com / Claude.ai in the browser) cannot run commands on your computer — use **Quick manual setup** below instead.

Paste this into your local AI coding agent:

> Set up https://github.com/hakonno/ntnu-idun-proxy on my machine.

## Quick manual setup

1. **Prerequisites check:** Verify you have Node.js, Git, and OpenSSH Client (`node -v`, `git --version`, `ssh -V`). Use a supported Node.js LTS, such as 22 or 24. The tool still runs on Node.js 18 and 20, which no longer get security updates.
   - Need an API key? First read [NTNU's official IDUN LLM API guidelines](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/), then request one at [ai.hpc.ntnu.no/api-key](https://ai.hpc.ntnu.no/api-key) (arrives by NTNU email). *(On campus / NTNU VPN only? You can also point clients directly to `https://llm.hpc.ntnu.no/v1` without SSH.)*
2. **Clone this repository:**
   ```bash
   git clone https://github.com/hakonno/ntnu-idun-proxy.git
   cd ntnu-idun-proxy
   ```
3. **SSH key & alias** (for off-campus use — skip if you already have `Host ntnu` working; **employees** use `login.ansatt.ntnu.no` instead of `login.stud.ntnu.no` below; if your `Host ntnu` is used for something else, name the block e.g. `ntnu-idun` and set `IDUN_SSH_HOST=ntnu-idun`):
   ```bash
   # macOS/Linux (do not overwrite if ~/.ssh/id_ed25519_ntnu already exists):
   ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_ntnu -C "ntnu-idun"
   ssh-copy-id -i ~/.ssh/id_ed25519_ntnu.pub <your-ntnu-username>@login.stud.ntnu.no
   ```
   ```powershell
   # Windows (PowerShell):
   New-Item -ItemType Directory -Force "$HOME\.ssh" | Out-Null
   ssh-keygen -t ed25519 -f "$HOME\.ssh\id_ed25519_ntnu" -C "ntnu-idun"
   Get-Content "$HOME\.ssh\id_ed25519_ntnu.pub" | ssh <your-ntnu-username>@login.stud.ntnu.no "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
   ```
   Add to `~/.ssh/config` (and verify with `ssh -o BatchMode=yes ntnu echo OK`):
   ```sshconfig
   Host ntnu
       Hostname login.stud.ntnu.no
       User <your-ntnu-username>
       IdentityFile ~/.ssh/id_ed25519_ntnu
       IdentitiesOnly yes
       ServerAliveInterval 30
       ServerAliveCountMax 3
       ExitOnForwardFailure yes
   ```
4. **Set your API key** (never commit it):
   - **macOS/Linux:** `export IDUN_API_KEY="sk-..."`
   - **Windows (PowerShell):**
     ```powershell
     [Environment]::SetEnvironmentVariable("IDUN_API_KEY", "sk-...", "User")
     $env:IDUN_API_KEY = "sk-..."
     ```
5. **Start & verify:**
   ```bash
   node idun-proxy.mjs on      # start local smart proxy
   node idun-proxy.mjs status  # check route (direct vs ssh-tunnel) & API
   node idun-proxy.mjs models  # list live available IDUN models
   ```
6. **Connect your AI tool** — point any local OpenAI-compatible client to:
   - **Base URL:** `http://127.0.0.1:18443/v1`
   - **API Key:** `$IDUN_API_KEY` (paste your key in GUI fields, or use `{env:IDUN_API_KEY}` / `{file:...}` in OpenCode)
   - *Don't have an AI coding tool yet?* Start with **[OpenCode](https://opencode.ai)** (terminal/desktop) or **[Cline](https://cline.bot)** (VS Code extension).

| Tool | How to connect |
| --- | --- |
| **VS Code Copilot Chat / Cline / Kilo Code / Roo Code** | Add custom OpenAI-compatible endpoint → Base URL `http://127.0.0.1:18443/v1` |
| **OpenCode / T3 Code** | Use `idun models --opencode` for [setup and model refreshes](docs/clients.md#opencode-model-setup) |
| **Python / OpenAI SDK** | `OPENAI_BASE_URL=http://127.0.0.1:18443/v1` + `OPENAI_API_KEY=$IDUN_API_KEY` |
| **Aider** | `OPENAI_API_BASE=http://127.0.0.1:18443/v1` + `OPENAI_API_KEY=$IDUN_API_KEY` + `--model openai/<id>` |
| **Continue / Zed / Hermes / other local tools** | Add a custom OpenAI-compatible provider with `http://127.0.0.1:18443/v1` |

*Beyond coding agents (Python/Jupyter, RAG embeddings, PDF OCR, batch scripts & NTNU usage limits): see [`docs/use-cases.md`](docs/use-cases.md) and [`docs/clients.md`](docs/clients.md).*

## Commands

- `node idun-proxy.mjs on` — start the local smart proxy
- `node idun-proxy.mjs status` — show active route (`direct` vs `ssh-tunnel`), API status, and whether the running proxy code matches the file on disk
- `node idun-proxy.mjs models` — list all live IDUN models
- `node idun-proxy.mjs models --opencode` — print live models with known OpenCode profiles as JSON. Reads the bundled example and leaves your config untouched.
- `node idun-proxy.mjs usage` — open your Feide token-usage dashboard
- `node idun-proxy.mjs stats` — open live IDUN cluster load stats
- `node idun-proxy.mjs off` — stop a proxy started with `on` (waits until it has exited). An always-on proxy run by a service is left alone, because the service would start it again; stop it through the service, or use `off --force` if you started it by hand
- `node idun-proxy.mjs restart` — restart a proxy started with `on`, so it runs the code now on disk
- `node idun-proxy.mjs proxy` — always-on mode for LaunchAgent / systemd / Task Scheduler (closes SSH tunnel after 3h idle while keeping the proxy listening)
- `node idun-proxy.mjs --version` — print the version
- `node idun-proxy.mjs help` — list the commands. When a command itself fails (for example the proxy cannot start, `off` cannot stop it, or an unknown command), it writes to stderr and exits non-zero. A completed `status` reports what it finds (such as `Proxy API: HTTP 503`) on stdout and exits 0. AGENTS.md lists which parts of the `status` output scripts can rely on

## Configuration (optional env vars)

| Variable | Default | Description |
| --- | --- | --- |
| `IDUN_SSH_HOST` | `ntnu` | SSH host alias in `~/.ssh/config` |
| `IDUN_LOCAL_PORT` | `18443` | Local HTTP proxy port (`SSH_PORT` uses `+1`) |
| `IDUN_IDLE_HOURS` | `3` | Auto-close SSH tunnel after N idle hours |
| `IDUN_API_KEY_FILE` | — | Key file read by `status` / `models` when `IDUN_API_KEY` is unset (the proxy itself only forwards your client's key) |

The proxy removes an empty `"tools": []` from `/v1/chat/completions` requests, because IDUN's gateway rejects it with HTTP 400. It only serves requests addressed to `127.0.0.1` / `localhost`.

## Updating

**DeepSeek Flash (December 2026):** Pulling this repo does not update your client settings. If you use `deepseek-ai/DeepSeek-V4.1-Flash-1017`, change the suffix to `-1214` in your client config and any saved model selections. For Instant, change `-1017-instant` to `-1214-instant`. In OpenCode, rename the matching keys under `provider.idun.models` (see [example](examples/opencode.json)), then reopen the client. For future changes, [refresh from the live list](docs/clients.md#opencode-model-setup).

Updating means updating this tool (`ntnu-idun-proxy`) from GitHub. It does not change anything at NTNU, IDUN or its models, and the tool never updates itself.

1. Get the new code in your clone: `git -C <path-to-your-clone> pull --ff-only`
2. Restart the proxy, because a running proxy keeps executing the old code:
   - **Started with `idun on`:** `idun restart`
   - **Always-on service:** restart it through that service:
     - macOS LaunchAgent: `launchctl kickstart -k gui/$(id -u)/<your LaunchAgent label>`
     - Linux systemd: `systemctl --user restart idun-proxy`
     - Windows scheduled task: `schtasks /End /TN "<task name>"`, then `schtasks /Run /TN "<task name>"`
3. Check with `idun status`. The line `Code: current` means the running proxy runs the same file you have on disk; `OUTDATED` means it still runs older (or other) code and needs a restart. `unknown` means it cannot be verified (for example, the proxy was started by a version older than 0.3.0); a restart fixes that too. This compares local files only; it does not contact GitHub.

To hear about new versions, use **Watch → Custom → Releases** on the [GitHub repo](https://github.com/hakonno/ntnu-idun-proxy). The release notes say what changed.

## Links & Official NTNU HPC Resources

- **Generate personal API key:** https://ai.hpc.ntnu.no/api-key *(store in `IDUN_API_KEY` env var or a `chmod 600` key file — never hardcode it in git-tracked config files)*
- **Live cluster load & stats:** https://ai.hpc.ntnu.no/stats
- **Official IDUN LLM API docs:** https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/
- **Web chat (Open WebUI):** https://chat.hpc.ntnu.no
- **Data privacy:** NTNU states that data does not leave the NTNU network and that API calls are not stored ([IDUN LLM docs](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/)). NTNU's [AI policy](https://i.ntnu.no/wiki/-/wiki/English/Use%20of%20ICT%20tools%20with%20generative%20artificial%20intelligence%20at%20NTNU%20-%20policy) still applies: personal or protected data needs approval. IDUN LLM is not one of NTNU's listed approved AI tools, so check what data classification you may use.

## Reusing this for your university

Many universities offer an LLM API that only answers from their own network, with SSH access to a login node. If yours is an OpenAI-compatible HTTPS API on port 443 with `/v1/models`, and SSH port forwarding works on its login node, you can fork this repo and change:

- `REMOTE_HOST` (the API host) and the default SSH alias (`ntnu`) at the top of `idun-proxy.mjs`
- `ISSUES_URL`, the `usage` and `stats` links at the bottom, and messages that name NTNU
- whether you need the `"tools": []` workaround (it fixes a bug in the vLLM version behind IDUN)
- the local port, if `18443` is taken

If you rename `idun-proxy.mjs`, also change the name in the process checks (`isOurProcess`) and in `test.mjs`. Run the tests on Node 22 or 24 (`node --test test.mjs`); they use local fixtures and placeholder hosts, not a real API. Please keep the safety rules: verify TLS for the real API host, never retry a failing SSH login in a loop, and never send the API key to a process you did not start.

## Support

This is an unofficial community tool. Report problems with it at [GitHub Issues](https://github.com/hakonno/ntnu-idun-proxy/issues), not to NTNU HPC support. Questions about IDUN itself (models, keys, quotas) go to NTNU HPC.
