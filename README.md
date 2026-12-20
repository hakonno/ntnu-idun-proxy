# Unofficial IDUN Proxy

A community project by [hakonno](https://github.com/hakonno), independent of NTNU. Runs locally on macOS, Windows and Linux.

**Use NTNU’s AI models on campus and at home with the same app settings, without having to start NTNU VPN or manage an SSH tunnel yourself.**

You can start a coding session on eduroam and pick it up on home Wi-Fi or a phone hotspot. Your app keeps the same local address. If the network drops during a reply, check the result before you retry. The proxy never resends a prompt on its own.

[IDUN](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/) is NTNU’s high-performance computing cluster. It runs models such as **DeepSeek, GLM, Kimi and Qwen**. A personal IDUN API key lets you use these models in your own tools.

- **[AI coding tools](docs/clients.md#connecting-local-clients)** — Codex CLI, Claude Code, T3 Code (via OpenCode), OpenCode and Cline for VS Code.
- **[Python and Jupyter](docs/use-cases.md)** — Call IDUN from scripts and notebooks to extract text from PDFs or search documents by meaning.

## Why use the proxy?

IDUN’s API is normally only accessible from the NTNU network or VPN. **Unofficial IDUN Proxy** runs on your computer and gives your apps one local address. Set up SSH once and point your apps at the proxy. While it’s running, it switches automatically between two ways of reaching IDUN.

- **On eduroam**, the proxy connects directly to IDUN.
- **At home without VPN**, the first request opens an SSH tunnel through NTNU. The proxy shares it across apps, closes it when idle and reopens it as needed.
- **Back on campus**, the proxy detects that IDUN is reachable again and switches new requests back to the direct connection.

If you already manage a tunnel by hand, the proxy takes care of starting it and reconnecting after network changes. If you always use the NTNU network or VPN, you can skip the proxy and connect directly to `https://llm.hpc.ntnu.no/v1` from an OpenAI-compatible app.

## What else can it do?

- **Find available models.** `idun models` lists current model IDs from NTNU, including new releases.
- **Refresh your OpenCode model list.** `idun models --opencode` generates [model entries](docs/clients.md#opencode-model-setup) you can merge into your config. It leaves your settings untouched.
- **[Troubleshoot a connection](#why-cant-i-connect).** `idun status` shows which route the proxy used, whether IDUN responded and, when available, what to try next.

## Start here

**New here?** Choose Go on macOS, Windows or Linux. This is a source release. Build the Go executable once per release. You can then run it without Go or Node.js. Off campus without VPN, you also need OpenSSH.

**Already using `idun`?** Keep your working setup. [Try Go alongside Node](docs/migration.md#try-it-alongside-node) before switching, or [update your existing installation](#updating-the-proxy). Your client address, API key and SSH settings can stay the same. Updating the Node script never switches you to Go.

**Just want to chat?** Open [NTNU’s web chat](https://chat.hpc.ntnu.no). On a shared lab computer or login node, ask the administrator about direct API access. Other local users may be able to reach the proxy and SSH tunnel ports.

Read [NTNU’s usage guidelines](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/) and [request an API key](https://ai.hpc.ntnu.no/api-key) if you need one. NTNU sends it to your university email. Keep your password and API key out of chat.

## Set up with your AI agent

Paste this into an agent with terminal access, or [set up manually](#quick-manual-setup).

> Set up https://github.com/hakonno/ntnu-idun-proxy for my preferred app or script. Read AGENTS.md from the latest stable release. Check what I already have and suggest the smallest change. Ask before installing, switching versions or editing settings. Let me enter secrets locally. Verify the proxy and help me test my client.

You can close the agent after setup. If you need a client, try [OpenCode](https://opencode.ai/product) or [Cline](https://docs.cline.bot/getting-started/installing-cline) for VS Code.

## Quick manual setup

1. **Get the source.** Open the [latest stable release](https://github.com/hakonno/ntnu-idun-proxy/releases/latest), download **Source code (zip)** and extract it to a new folder. No GitHub account or Git installation is needed. Open Terminal or PowerShell in the folder containing `go.mod`. Keep using that window.

2. **Build the command.** Use [Go 1.27.5 or newer](https://go.dev/doc/install). These commands use your installed Go compiler and prevent an [automatic compiler download](https://go.dev/doc/toolchain). Check for `idun-proxy 0.6.0`.

   **macOS or Linux**
   ```sh
   GOTOOLCHAIN=local go version
   GOTOOLCHAIN=local go build -trimpath -o ./bin/idun .
   ./bin/idun --version
   ```

   **Windows (PowerShell, no WSL required)**
   ```powershell
   $env:GOTOOLCHAIN = "local"  # This PowerShell session only
   go version
   go build -trimpath -o .\bin\idun.exe .
   .\bin\idun.exe --version
   ```

   Already have a supported [Node.js LTS](https://nodejs.org/en/about/previous-releases) and prefer to skip the build? Use the bundled fallback with `node idun-proxy.mjs --version`. It prints `idun-proxy 0.5.1`. Keep the extracted folder together.

3. **Set up off-campus access (optional).** On the NTNU network or VPN, skip to step 4. To connect from home without VPN, check `ssh -V` first.

   Skip this step if `ssh ntnu` already works with your NTNU key. Replace `<your-ntnu-username>` including the brackets with your NTNU username. Employees should replace `login.stud.ntnu.no` with `login.ansatt.ntnu.no` throughout. Keep existing keys. Skip key generation if the file already exists. Verify the SSH host key before accepting it.

   **Already using `ntnu` for another host?** Leave it alone. In the example below use `Host ntnu-idun` and verify with `ssh -o BatchMode=yes ntnu-idun echo OK`. Before starting the proxy, run `export IDUN_SSH_HOST=ntnu-idun` in bash/zsh or `$env:IDUN_SSH_HOST = "ntnu-idun"` in PowerShell. Use the same setting in any login service.

   ```bash
   # macOS/Linux (do not overwrite if ~/.ssh/id_ed25519_ntnu already exists):
   mkdir -p ~/.ssh
   ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_ntnu -C "ntnu-idun"
   ssh-copy-id -i ~/.ssh/id_ed25519_ntnu.pub <your-ntnu-username>@login.stud.ntnu.no
   ```
   ```powershell
   # Windows (PowerShell):
   New-Item -ItemType Directory -Force "$HOME\.ssh" | Out-Null
   ssh-keygen -t ed25519 -f "$HOME\.ssh\id_ed25519_ntnu" -C "ntnu-idun"
   Get-Content "$HOME\.ssh\id_ed25519_ntnu.pub" | ssh <your-ntnu-username>@login.stud.ntnu.no "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
   ```
   Add this block to `~/.ssh/config` only if the alias is missing. Replace the username and check the login host. For a passphrase-protected key, load it into `ssh-agent` first. For the default alias, verify with `ssh -o BatchMode=yes ntnu echo OK`.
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
4. **Enter your [IDUN API key](#start-here) for this terminal window.** If this terminal already has `IDUN_API_KEY` or `IDUN_API_KEY_FILE` set, skip this step. Run the command below, then paste the key at the hidden prompt and press Enter. Repeat this step in a new terminal if you need to check the model list again.

   **macOS/Linux (bash or zsh)**
   ```bash
   printf 'IDUN API key: ' && read -rs IDUN_API_KEY && export IDUN_API_KEY && echo
   ```

   **Windows (PowerShell)**
   ```powershell
   $env:IDUN_API_KEY = [Net.NetworkCredential]::new('', (Read-Host 'IDUN API key' -AsSecureString)).Password
   ```

5. **Start and verify.** Run the two commands in your row. The first starts the proxy and checks the connection. Look for `Proxy API: OK` before listing models. If it fails, [check the reported error](#why-cant-i-connect).

   | Setup | Start | List models |
   | --- | --- | --- |
   | macOS or Linux | `./bin/idun on` | `./bin/idun models` |
   | Windows | `.\bin\idun.exe on` | `.\bin\idun.exe models` |
   | Node fallback | `node idun-proxy.mjs on` | `node idun-proxy.mjs models` |

   Throughout this guide, replace `idun` with the command in your row unless you [installed a shortcut](docs/migration.md#first-run). For example, use `./bin/idun off` on macOS or Linux.

6. **Connect your app.** Use your IDUN API key and a model ID from step 5. An app launched outside this terminal may need its own key configuration. The address depends on the client. See the [client guide](docs/clients.md#connecting-local-clients) for details.

| Tool | How to connect |
| --- | --- |
| **Codex CLI** | Use a [custom provider](docs/clients.md#codex-cli) with `http://127.0.0.1:18443/v1` |
| **Claude Code** | Set `ANTHROPIC_BASE_URL` to `http://127.0.0.1:18443` (without `/v1`) and use the [IDUN settings](docs/clients.md#connecting-local-clients) |
| **VS Code Copilot Chat / Cline / Kilo Code / Roo Code** | Add custom OpenAI-compatible endpoint → Base URL `http://127.0.0.1:18443/v1` |
| **OpenCode / T3 Code** | Set up [OpenCode](docs/clients.md#opencode-model-setup) first. In [T3 Code](docs/clients.md#connecting-local-clients), select the OpenCode provider. |
| **Python / OpenAI SDK** | [Python setup](docs/clients.md#python-and-aider) or [read the key from the environment](docs/use-cases.md#quick-recipes--official-references) |
| **Aider** | [Aider setup](docs/clients.md#python-and-aider) and `--model openai/<id>` |
| **Continue / Zed / Hermes / other local tools** | Add a custom OpenAI-compatible provider with `http://127.0.0.1:18443/v1` |

**Try it out.** In your app, select an IDUN model from the list in step 5 and send a short test message such as “What is 2 + 2?” If it fails, run `idun status` and check the `Detail` or `Tip` line.

See [client setup](docs/clients.md) and [Python, embeddings, OCR and NTNU usage limits](docs/use-cases.md).

## Why can't I connect?

Run `idun status` once. For a manual Node installation, run `node idun-proxy.mjs status` in the project folder. This checks the model list and may open an SSH tunnel. It sends no chat prompt.

| What you see | What to try |
| --- | --- |
| `IDUN proxy: off` | Run `idun on` for an on-demand setup. If you use a login service, check that service first. |
| `IDUN proxy: unknown` | Another program may own the port. Identify it before sending a key or stopping anything. |
| `Proxy API: OK` | The proxy reached IDUN. Check the address, key and selected model in [your app](docs/clients.md#connecting-local-clients). |
| `Proxy API: HTTP 401` | Check whether this terminal can access the intended key. Your app may use a different key. Never paste either key into chat. |
| `HTTP 502`, `HTTP 503` or `failed` | Read any `Detail` and `Tip` lines. After switching networks, [check Wi-Fi sign-in and SSH access](#when-ssh-is-blocked). Avoid repeated login attempts. |

**Want help from a coding agent?** Give an agent with local terminal access this request.

> Why can't I reach IDUN? Read https://github.com/hakonno/ntnu-idun-proxy/blob/main/AGENTS.md. Check the installed version and status once. Explain which part failed and the smallest fix. Ask before changing anything. Never display credentials. If this looks like a proxy bug, draft a public-safe issue for my review without posting it.

## How it works

Both the native Go build and the Node.js script use their standard libraries and the system SSH client. The proxy checks whether it can reach IDUN over HTTPS without sending your API key. It checks again after waking from sleep or detecting a change in local network addresses. Two networks can give you the same address, so some switches are only discovered when a connection fails.

| Where you are | Route (`idun status`) | What the proxy does |
| --- | --- | --- |
| NTNU network (eduroam, cable) or NTNU VPN | `direct` | HTTPS straight to `llm.hpc.ntnu.no` |
| Anywhere else | `ssh-tunnel` | Opens one SSH port forward (`ssh -N`, no remote commands) through your NTNU login node, and closes it after 3 h idle |
| SSH tunnel cannot start | `ssh-tunnel` | Returns HTTP `503` with `Retry-After`. The wait starts at 5 seconds and doubles up to 5 minutes. Authentication and configuration errors pause SSH attempts for 15 minutes. |

With `idun on`, the proxy stops after three idle hours by default. In always-on mode (`idun proxy`), only the SSH tunnel closes. The proxy reopens it on demand. A streaming reply stays active while data flows. A connection that stays silent for the full idle period can close.

### When SSH is blocked

Some train, hotel and guest Wi-Fi networks block outgoing SSH (port 22). A timeout can also mean that Wi-Fi needs a browser sign-in, the signal is weak or the login server is unavailable. Run `idun status` and read `Detail` and `Tip`. The same hints appear in `idun models` when it uses the running proxy.

**First, finish any Wi-Fi sign-in in your browser.** If both routes failed, the next request can check direct access again once the previous check is five seconds old, even on the same IP. Try `idun status` again. SSH follows its own retry timer. A detected network change clears the wait for temporary errors. A rejected login stays blocked, so check the SSH key before retrying.

If the network still blocks SSH, try one of these options.

- **Another network**, such as a phone hotspot. Nothing else to change.
- **NTNU VPN.** If the network allows the VPN and IDUN becomes reachable, the proxy switches to `direct` after its next successful check.
- **A jump host** you can reach in another way, such as your own server over Tailscale or WireGuard. Add a host that jumps through it to `~/.ssh/config` and set `IDUN_SSH_HOST` to it, also for an always-on service:

  ```sshconfig
  Host ntnu-via-jump
    Hostname login.stud.ntnu.no
    User <your-ntnu-username>
    IdentityFile ~/.ssh/id_ed25519_ntnu
    IdentitiesOnly yes
    ProxyJump <your-server>
  ```

  Your NTNU key stays on your computer; the jump host only forwards the connection. Test with `ssh -o BatchMode=yes ntnu-via-jump echo OK`.

### Network and logs

- The native CLI verifies the local proxy before sending a key to it. Other apps connecting to the local URL do not perform that check. If status reports an unknown listener, identify it before connecting any app. [Loopback is shared by local programs](https://www.rfc-editor.org/rfc/rfc8252#section-8.1).
- A GUI app, a terminal and a login service may have different settings. Match the client URL to the proxy port. Set a custom SSH alias in the environment that starts the proxy. The client supplies its own key, so a successful terminal check cannot verify the app's key.
- The running proxy connects to `llm.hpc.ntnu.no` and, when needed, your SSH login host. It has no telemetry.
- [Release checks](#checking-for-updates) are separate from proxy traffic. The CLI never needs your IDUN key to check GitHub.
- It does not store your API key. It forwards the `Authorization` header your client sends.
- It only listens on `127.0.0.1`.
- `~/.idun-tunnel/tunnel.log` holds status lines only, never prompts or keys. It is rotated at 1 MB.

## Commands

Use the command from [step 5](#quick-manual-setup) or your installed `idun` shortcut. Use the same installation for start and stop.

| Command | What it does |
| --- | --- |
| `idun on` | Start on demand and check the connection. Run this again after a reboot or three idle hours. |
| `idun status` | Show the route, API result and whether the running code matches your local file. |
| `idun models` | List available models. |
| `idun models --opencode` | Print model entries for OpenCode without modifying settings. |
| `idun usage` / `idun stats` | Open your usage dashboard or the cluster load page. |
| `idun off` | Stop an on-demand proxy. Stop a login service through its service manager. |
| `idun restart` | Restart an on-demand proxy using the executable or script on disk. |
| `idun proxy` | Run continuously in the foreground, for example under a login service. Use `off --force` only if you started it by hand. |
| `idun update` | Check for a stable release on GitHub (Go only). Nothing is installed. |
| `idun --version` / `idun help` | Show the installed version or commands. |

A completed status check exits successfully even if IDUN is unreachable. Read the [status fields](AGENTS.md#reading-idun-status-stable-output) to see what happened. Failed commands report errors on stderr and exit non-zero.

## Configuration (optional env vars)

| Variable | Default | Description |
| --- | --- | --- |
| `IDUN_UPDATE_CHECK` | off | Go only. Set to `1` in your terminal for [occasional release notifications](#checking-for-updates). |
| `IDUN_SSH_HOST` | `ntnu` | SSH host alias in `~/.ssh/config` |
| `IDUN_LOCAL_PORT` | `18443` | Local HTTP proxy port (`SSH_PORT` uses `+1`) |
| `IDUN_IDLE_HOURS` | `3` | Idle limit for connections and the SSH tunnel. Also stops the on-demand proxy. |
| `IDUN_API_KEY_FILE` | — | Key file read by `status` / `models` when `IDUN_API_KEY` is unset (the proxy itself only forwards your client's key) |

For uncompressed JSON requests up to 4 MiB to `/v1/chat/completions`, the proxy removes an empty `"tools": []` that IDUN's gateway can reject with HTTP 400. It forwards larger bodies unchanged. The CLI also limits model lists to 4 MiB. This limit does not apply to streamed replies. The proxy only serves requests addressed to `127.0.0.1` / `localhost`.

## Updating

### Checking for updates

- **Go** — run `idun update` (or `./bin/idun update` from the checkout). If a newer stable release exists, you get its version, a short summary when available and a link to review the release. You decide whether and when to install it. Your proxy and active replies keep running.
- **Optional reminders** — set `IDUN_UPDATE_CHECK=1` in the terminal where you run `idun`. Interactive `on`, `restart` and `status` then check about once a day. Unset it to stop. No scheduled task is added. The check remembers the release tag and a short summary in `~/.idun-tunnel/release.json` for 24 hours. An unreachable GitHub does not make the proxy fail.
- **Node or older versions** — visit [GitHub Releases](https://github.com/hakonno/ntnu-idun-proxy/releases) or subscribe to release notifications. Older installations cannot display new notices until you update them.

Checks use a public HTTPS request to `api.github.com`. GitHub sees your connection and a generic client name. No API key, prompts or installed version are sent. There is no automatic download or restart. The separate `Code:` line checks only the local file. You can see `Code: current` even when a newer release is available.

### When NTNU changes models

Run `idun models` to see the current IDs from NTNU. The proxy forwards new IDs immediately, even on an older release. If your client saves a model ID, select a replacement when NTNU retires it. Pulling this repo leaves client settings untouched.

For OpenCode, run `idun models --opencode` and [merge the entries you want](docs/clients.md#opencode-model-setup). New model families can be used through the proxy before the example includes a profile for them.

### Updating the proxy

Wait for active replies to finish before restarting. Keep your previous installation until you have checked the new one.

- **Go** — [build the new release separately and replace the executable](docs/migration.md#update-or-roll-back). Updating the source alone leaves your current executable unchanged.
- **Node from a ZIP** — extract the new release into a separate folder. Stop the old copy, then use the script in the new folder. Update any shortcut or login service that points to the old folder. Keep the old folder for rollback.
- **Node from Git** — if your clone tracks the main branch, run `git pull --ff-only` there. This follows the branch, which can include unreleased changes. For a stable snapshot use the release ZIP instead. Restart with `idun restart` or restart your existing [login service](docs/migration.md#existing-login-services).

Check `idun --version` and `idun status`. If `Code: OUTDATED` appears, check which file the service runs. If the code is `unknown`, verify the listener and shortcut before deciding whether to restart.

To hear about new versions, use **Watch → Custom → Releases** on the [GitHub repo](https://github.com/hakonno/ntnu-idun-proxy). The release notes say what changed.

### Stop or remove the proxy

If you started it with `idun on`, run `idun off`. If you set up automatic startup, [stop the service](docs/migration.md#existing-login-services) first and remove only the login entry you created. Then remove the shortcut you installed and the corresponding program file. Leave shared SSH keys, API keys and client settings alone. The proxy has no separate updater to uninstall.

## Links & Official NTNU HPC Resources

- **Generate personal API key:** https://ai.hpc.ntnu.no/api-key *(store in `IDUN_API_KEY` env var or a `chmod 600` key file — never hardcode it in git-tracked config files)*
- **Live cluster load & stats:** https://ai.hpc.ntnu.no/stats
- **Official IDUN LLM API docs:** https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/
- **Web chat (Open WebUI):** https://chat.hpc.ntnu.no
- **Data privacy:** NTNU states that data does not leave the NTNU network and that API calls are not stored ([IDUN LLM docs](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/)). NTNU's [AI policy](https://i.ntnu.no/wiki/-/wiki/English/Use%20of%20ICT%20tools%20with%20generative%20artificial%20intelligence%20at%20NTNU%20-%20policy) still applies: personal or protected data needs approval. IDUN LLM is not one of NTNU's listed approved AI tools, so check what data classification you may use.

## Reusing this for your university

Many universities offer an LLM API that only answers from their own network, with SSH access to a login node. If yours is an OpenAI-compatible HTTPS API on port 443 with `/v1/models`, and SSH port forwarding works on its login node, you can fork this repo and change:

- the API host and default SSH alias in `main.go` and `idun-proxy.mjs`
- the project identity and release endpoints in `update.go`, troubleshooting links in `proxy.go`, and the `usage`, `stats` and support links in both implementations
- the client examples, including the profiles embedded from `examples/opencode.json`
- whether you need the `"tools": []` workaround (it fixes a bug in the vLLM version behind IDUN)
- the local port, if `18443` is taken

If you rename `idun-proxy.mjs`, also change the name in the process checks (`isOurProcess`) and in `test.mjs`. Run the [native and Node tests](docs/migration.md#local-tests-for-contributors). Verify TLS for the real API host, never retry a failing SSH login in a loop, and never send the API key to a process you did not start.

## Support

This is an unofficial community tool. You can [search existing issues](https://github.com/hakonno/ntnu-idun-proxy/issues) without an account. Sign in to GitHub to report a proxy bug. Include your OS, proxy version, what happened and the relevant status codes. Omit keys, usernames, private paths, prompts and full logs. Questions about IDUN itself (models, keys, quotas) go to NTNU HPC.
