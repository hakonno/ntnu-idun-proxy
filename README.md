# ntnu-idun-proxy

> **Unofficial** community tool (not affiliated with NTNU HPC).

Use NTNU’s AI models in an app on your computer, on or off campus. This small tool connects your app to IDUN on macOS, Windows and Linux without requiring NTNU VPN or administrator access to run the proxy.

## Start here

- **Just want to chat?** Open [NTNU’s web chat](https://chat.hpc.ntnu.no). You can skip the rest of this guide.
- **Already have an AI assistant that can run commands on your computer?** [Ask it to help with setup](#set-up-with-your-ai-agent).
- **Don’t have a coding tool yet?** Try [OpenCode](https://opencode.ai/product) for a desktop app or terminal, or [Cline](https://docs.cline.bot/getting-started/installing-cline) if you already use VS Code. You only need one. If it needs IDUN to work, follow the [manual setup](#quick-manual-setup) first.
- **Writing a script?** Follow the [manual setup](#quick-manual-setup), then try the [Python example](docs/use-cases.md).

## Set up with your AI agent

Paste this into a local assistant that already works and can run commands on your computer:

> Help me set up https://github.com/hakonno/ntnu-idun-proxy. Read its AGENTS.md first. I’m new to this. Check what I already have, help me choose an app if needed, and explain each step in plain language. Ask before installing anything or changing my settings. Show me how to check that IDUN works in my app.

If you only have a browser chat, you can ask it to walk you through the [manual setup](#quick-manual-setup) one step at a time. Tell it which operating system you use. You’ll run the commands yourself.

**Keep your NTNU password and API key out of chat.** An API key is a private code that lets an app use IDUN on your behalf.

## How it works

- **On campus (eduroam / NTNU network):** Routes requests **directly** to `https://llm.hpc.ntnu.no` (no SSH tunnel).
- **Off campus (home / café):** Automatically opens an on-demand SSH tunnel via your NTNU login node (`login.stud.ntnu.no` for students, `login.ansatt.ntnu.no` for employees) with TLS/SNI verification. With `idun on`, the proxy stops after 3 hours idle; with `idun proxy` (e.g. macOS LaunchAgent), only the SSH tunnel closes while the lightweight proxy keeps listening.
- **One `baseURL` everywhere:** Point OpenCode, Cline, Kilo Code, Roo Code, Continue, Zed, Aider, or any local OpenAI-compatible client to `http://127.0.0.1:18443/v1` (check available model IDs anytime via `GET /v1/models`).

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

## Quick manual setup

Open **Terminal** on macOS or Linux, or **PowerShell** on Windows. Run the commands one at a time in the same window. Where there are separate blocks, use the one for your operating system.

1. **Prerequisites check:** Verify you have Node.js, Git, and OpenSSH Client (`node -v`, `git --version`, `ssh -V`). Use a supported Node.js LTS, such as 22 or 24. The tool still runs on Node.js 18 and 20, which no longer get security updates.
   - Need an API key? First read [NTNU's official IDUN LLM API guidelines](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/), then request one at [ai.hpc.ntnu.no/api-key](https://ai.hpc.ntnu.no/api-key) (arrives by NTNU email). *(On campus / NTNU VPN only? You can also point clients directly to `https://llm.hpc.ntnu.no/v1` without SSH.)*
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
4. **Enter your API key for this terminal window.** If you already have `IDUN_API_KEY` set, skip this step. Run the command below, then paste the key at the hidden prompt and press Enter. Repeat this step in a new terminal if you need to check the model list again.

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

6. **Connect your AI tool** — point any local OpenAI-compatible client to:
   - **Base URL:** `http://127.0.0.1:18443/v1`
   - **API key:** Enter the key in the app’s API key field. Apps opened outside this terminal may need their own [key setup](docs/clients.md#connecting-local-clients).

| Tool | How to connect |
| --- | --- |
| **VS Code Copilot Chat / Cline / Kilo Code / Roo Code** | Add custom OpenAI-compatible endpoint → Base URL `http://127.0.0.1:18443/v1` |
| **OpenCode / T3 Code** | Use `node idun-proxy.mjs models --opencode` for [setup and model refreshes](docs/clients.md#opencode-model-setup) |
| **Python / OpenAI SDK** | `OPENAI_BASE_URL=http://127.0.0.1:18443/v1` + `OPENAI_API_KEY=$IDUN_API_KEY` |
| **Aider** | `OPENAI_API_BASE=http://127.0.0.1:18443/v1` + `OPENAI_API_KEY=$IDUN_API_KEY` + `--model openai/<id>` |
| **Continue / Zed / Hermes / other local tools** | Add a custom OpenAI-compatible provider with `http://127.0.0.1:18443/v1` |

**Try it out.** In your app, select an IDUN model from the list in step 5 and send a short test message such as “What is 2 + 2?” If it fails, run `node idun-proxy.mjs status` again and check the `Detail` or `Tip` line.

See [client setup](docs/clients.md) and [Python, embeddings, OCR and NTNU usage limits](docs/use-cases.md).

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
