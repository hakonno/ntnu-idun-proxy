# NTNU IDUN Proxy

**Use NTNU’s AI models on campus and at home with the same app settings, without having to start NTNU VPN or manage an SSH tunnel yourself.**

You can start a coding session on eduroam and pick it up on your home Wi-Fi. As long as the proxy is running, it handles the switch automatically when you send your next prompt.

[IDUN](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/) is NTNU’s high-performance computing cluster. It runs models such as **DeepSeek, GLM, Kimi and Qwen**. A personal IDUN API key lets you use these models in your own tools.

- **[AI coding tools](docs/clients.md#connecting-local-clients)** — Codex CLI, Claude Code, T3 Code (via OpenCode), OpenCode and Cline for VS Code.
- **[Python and Jupyter](docs/use-cases.md)** — Call IDUN from scripts and notebooks to extract text from PDFs or search documents by meaning.

## Why use the proxy?

IDUN’s API is normally only accessible from the NTNU network or VPN. **NTNU IDUN Proxy** runs on your computer and gives your apps one local address. Set up SSH once and point your apps at the proxy. While it’s running, it switches automatically between two ways of reaching IDUN.

- **On eduroam**, the proxy connects directly to IDUN.
- **At home without VPN**, the first request opens an SSH tunnel through NTNU. The proxy shares it across apps, closes it when idle and reopens it as needed.
- **Back on campus**, the proxy detects that IDUN is reachable again and switches new requests back to the direct connection.

If you already manage a tunnel by hand, the proxy takes care of starting it and reconnecting after network changes. If you always use the NTNU network or VPN, you can skip the proxy and connect directly to `https://llm.hpc.ntnu.no/v1` from an OpenAI-compatible app.

## What else can it do?

- **Find available models.** `idun models` lists current model IDs from NTNU, including new releases.
- **Refresh your OpenCode model list.** `idun models --opencode` generates [model entries](docs/clients.md#opencode-model-setup) you can merge into your config. It leaves your settings untouched.
- **Troubleshoot a connection.** `idun status` shows which route the proxy used, whether IDUN responded and, when available, what to try next.

*Unofficial community project for macOS, Windows and Linux. Independent of NTNU HPC.*

## Start here

1. Read [NTNU’s usage guidelines](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/) and [request an API key](https://ai.hpc.ntnu.no/api-key) if you don’t have one. NTNU sends it to your university email.
2. [Set up with an AI agent](#set-up-with-your-ai-agent) or follow the [manual setup](#quick-manual-setup).
3. [Connect your app](docs/clients.md#connecting-local-clients) or [try the Python example](docs/use-cases.md).

**Looking for a coding tool?** Try [OpenCode](https://opencode.ai/product) for desktop or terminal, or [Cline](https://docs.cline.bot/getting-started/installing-cline) if you use VS Code.

**Just want to chat?** Open [NTNU’s web chat](https://chat.hpc.ntnu.no) and skip the setup.

## Set up with your AI agent

Paste this into an AI agent with local terminal access:

> Set up https://github.com/hakonno/ntnu-idun-proxy on my computer. Read the repo’s AGENTS.md first, ask before installing anything or changing settings, and verify the setup.

Using a browser chat? Share your operating system and the [manual setup guide](#quick-manual-setup) with your assistant. Run the commands locally.

**Keep your NTNU password and API key out of chat.** An API key is a private code that lets an app use IDUN on your behalf.

## Quick manual setup

The manual setup uses `node idun-proxy.mjs` wherever this guide uses the `idun` shortcut.

Open **Terminal** on macOS or Linux, or **PowerShell** on Windows. Run the commands one at a time in the same window. Where there are separate blocks, use the one for your operating system.

1. **Check your tools.** Run `node -v` and `git --version`. For off-campus access without VPN, also check `ssh -V`. Use a supported Node.js LTS, such as 22 or 24. The tool still runs on Node.js 18 and 20, which no longer get security updates.
2. **Download the proxy and open its folder:**
   ```bash
   git clone https://github.com/hakonno/ntnu-idun-proxy.git
   cd ntnu-idun-proxy
   ```
3. **Set up off-campus access (optional).** If you are on eduroam, the NTNU network or NTNU VPN, skip to step 4 to try IDUN now. You can come back to this step later to connect from home without VPN.

   SSH lets the proxy connect through NTNU when you are off campus. Skip this step if `ssh ntnu` already works with a key. Replace `<your-ntnu-username>` including the brackets with your NTNU username. Employees should use `login.ansatt.ntnu.no` instead of the student address below. If `Host ntnu` already points elsewhere, use `Host ntnu-idun` and set `IDUN_SSH_HOST=ntnu-idun`. Keep any existing keys.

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
4. **Enter your [IDUN API key](#start-here) for this terminal window.** If you already have `IDUN_API_KEY` set, skip this step. Run the command below, then paste the key at the hidden prompt and press Enter. Repeat this step in a new terminal if you need to check the model list again.

   **macOS/Linux (bash or zsh)**
   ```bash
   printf 'IDUN API key: ' && read -rs IDUN_API_KEY && export IDUN_API_KEY && echo
   ```

   **Windows (PowerShell)**
   ```powershell
   $env:IDUN_API_KEY = [Net.NetworkCredential]::new('', (Read-Host 'IDUN API key' -AsSecureString)).Password
   ```

5. **Start & verify:**
   ```bash
   node idun-proxy.mjs on      # start local smart proxy
   node idun-proxy.mjs status  # check route (direct vs ssh-tunnel) & API
   node idun-proxy.mjs models  # list live available IDUN models
   ```
   Look for `Proxy API: OK` and a list of model names. Keep this window open for the remaining steps.

6. **Connect your app.** Use your IDUN API key and a model ID from step 5. The address depends on the client. See the [client guide](docs/clients.md#connecting-local-clients) for details.

| Tool | How to connect |
| --- | --- |
| **Codex CLI** | Use a [custom provider](docs/clients.md#codex-cli) with `http://127.0.0.1:18443/v1` |
| **Claude Code** | Set `ANTHROPIC_BASE_URL` to `http://127.0.0.1:18443` (without `/v1`) and use the [IDUN settings](docs/clients.md#connecting-local-clients) |
| **VS Code Copilot Chat / Cline / Kilo Code / Roo Code** | Add custom OpenAI-compatible endpoint → Base URL `http://127.0.0.1:18443/v1` |
| **OpenCode / T3 Code** | Set up [OpenCode](docs/clients.md#opencode-model-setup) first. In [T3 Code](docs/clients.md#connecting-local-clients), select the OpenCode provider. |
| **Python / OpenAI SDK** | `OPENAI_BASE_URL=http://127.0.0.1:18443/v1` + `OPENAI_API_KEY=$IDUN_API_KEY` |
| **Aider** | `OPENAI_API_BASE=http://127.0.0.1:18443/v1` + `OPENAI_API_KEY=$IDUN_API_KEY` + `--model openai/<id>` |
| **Continue / Zed / Hermes / other local tools** | Add a custom OpenAI-compatible provider with `http://127.0.0.1:18443/v1` |

**Try it out.** In your app, select an IDUN model from the list in step 5 and send a short test message such as “What is 2 + 2?” If it fails, run `node idun-proxy.mjs status` again and check the `Detail` or `Tip` line.

See [client setup](docs/clients.md) and [Python, embeddings, OCR and NTNU usage limits](docs/use-cases.md).

## How it works

The proxy uses Node.js with no third-party dependencies. It checks whether it can reach IDUN directly over HTTPS. When it detects a network change or wakes from sleep, it checks again before routing new requests. A request already in progress may need to be retried if its connection drops.

| Where you are | Route (`idun status`) | What the proxy does |
| --- | --- | --- |
| NTNU network (eduroam, cable) or NTNU VPN | `direct` | HTTPS straight to `llm.hpc.ntnu.no` |
| Anywhere else | `ssh-tunnel` | Opens one SSH port forward (`ssh -N`, no remote commands) through your NTNU login node, and closes it after 3 h idle |
| SSH login fails | — | Answers with a JSON `503` + `Retry-After` and a fix hint instead of retrying: 5 s doubling up to 5 min, 15 min for auth errors, so NTNU's login nodes are never hammered |

With `idun on`, the proxy stops after three idle hours by default. In always-on mode (`idun proxy`), only the SSH tunnel closes. The proxy reopens it on demand.

### Network and logs

- It only connects to `llm.hpc.ntnu.no`, plus your SSH login host when off campus. It has no telemetry.
- It does not store your API key. It forwards the `Authorization` header your client sends.
- It only listens on `127.0.0.1`.
- `~/.idun-tunnel/tunnel.log` holds status lines only, never prompts or keys. It is rotated at 1 MB.

## Commands

Run these from the repository folder. If you installed the `idun` shortcut, `idun status` is equivalent to `node idun-proxy.mjs status`.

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

If you followed the manual setup, replace `idun` in the commands below with `node idun-proxy.mjs` from the repository folder.

### When NTNU changes models

Run `idun models` to see the current IDs from NTNU. The proxy forwards new IDs immediately, even on an older release. If your client saves a model ID, select a replacement when NTNU retires it. Pulling this repo leaves client settings untouched.

For OpenCode, run `idun models --opencode` and [merge the entries you want](docs/clients.md#opencode-model-setup). New model families can be used through the proxy before the example includes a profile for them.

### Updating the proxy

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
