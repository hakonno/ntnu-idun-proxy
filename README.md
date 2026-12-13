# ntnu-idun-proxy

A tiny, zero-dependency Node.js smart proxy for the **NTNU IDUN LLM API** (`https://llm.hpc.ntnu.no/v1`) that works identically on **macOS, Windows, and Linux** — without needing NTNU VPN or `sudo`.

- **On campus (eduroam / NTNU network):** Routes requests **directly** to `https://llm.hpc.ntnu.no` (no SSH tunnel).
- **Off campus (home / café):** Automatically opens an on-demand SSH tunnel via `login.stud.ntnu.no` with TLS/SNI verification. With `idun on`, the proxy stops after 3 hours idle; with `idun proxy` (e.g. macOS LaunchAgent), only the SSH tunnel closes while the lightweight proxy keeps listening.
- **One `baseURL` everywhere:** Point OpenCode, Cursor, Cline, Continue, or any OpenAI-compatible client to `http://127.0.0.1:18443/v1` (check available model IDs anytime via `GET /v1/models`).

## Set up with your AI agent

> **Note:** This requires a **local AI coding agent with terminal access** (such as Claude Code, Codex CLI, OpenCode, Cursor, Windsurf, Cline/Roo Code, or Antigravity). A standard web chat (e.g. ChatGPT.com / Claude.ai in the browser) cannot run commands on your computer — use **Quick manual setup** below instead.

Paste this into your local AI coding agent:

> Set up https://github.com/hakonno/ntnu-idun-proxy on my machine.

## Quick manual setup

1. **Requirements:** Node.js >= 18, `ssh`, and an NTNU IDUN API key from [ai.hpc.ntnu.no/api-key](https://ai.hpc.ntnu.no/api-key) *(please read and follow [NTNU's official IDUN / LLM API guidelines](https://www.hpc.ntnu.no/idun/documentation/) before requesting a key)*.
2. **SSH key & alias** (for off-campus use):
   ```bash
   ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_ntnu -C "ntnu-idun"
   # macOS/Linux: ssh-copy-id -i ~/.ssh/id_ed25519_ntnu.pub <your-ntnu-username>@login.stud.ntnu.no
   ```
   Add to `~/.ssh/config`:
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
3. **Export your key:** `export IDUN_API_KEY="sk-..."` (never commit it).
4. **Run:**
   ```bash
   node idun-proxy.mjs on      # start local smart proxy
   node idun-proxy.mjs status  # check route (direct vs ssh-tunnel) & API
   node idun-proxy.mjs models  # list live available IDUN models
   node idun-proxy.mjs usage   # open your Feide token-usage dashboard
   node idun-proxy.mjs stats   # open live IDUN cluster load stats
   node idun-proxy.mjs off     # stop local proxy
   ```
5. **Connect your AI tool** — point any OpenAI-compatible client to:
   - **Base URL:** `http://127.0.0.1:18443/v1`
   - **API Key:** `$IDUN_API_KEY`
   - **Models:** Fetch live IDs via `curl -H "Authorization: Bearer $IDUN_API_KEY" http://127.0.0.1:18443/v1/models`

| Tool | How to connect |
| --- | --- |
| **Cursor** | Settings → Models → Override OpenAI Base URL → `http://127.0.0.1:18443/v1` |
| **VS Code Copilot Chat / Cline / Kilo Code / Roo Code** | Add custom OpenAI-compatible endpoint → Base URL `http://127.0.0.1:18443/v1` |
| **OpenCode / T3 Code** | See [`examples/opencode.json`](examples/opencode.json) |
| **Aider / Python / CLI** | `OPENAI_BASE_URL=http://127.0.0.1:18443/v1` + `OPENAI_API_KEY=$IDUN_API_KEY` |
| **Continue / Zed / Hermes / other** | Add a custom OpenAI-compatible provider with `http://127.0.0.1:18443/v1` |

## Configuration (optional env vars)

| Variable | Default | Description |
| --- | --- | --- |
| `IDUN_SSH_HOST` | `ntnu` | SSH host alias in `~/.ssh/config` |
| `IDUN_LOCAL_PORT` | `18443` | Local HTTP proxy port (`SSH_PORT` uses `+1`) |
| `IDUN_IDLE_HOURS` | `3` | Auto-close SSH tunnel after N idle hours |

## Links & Official NTNU HPC Resources

- **Generate personal API key:** https://ai.hpc.ntnu.no/api-key *(store in `IDUN_API_KEY` env var or a `chmod 600` key file — never hardcode it in git-tracked config files)*
- **Live cluster load & stats:** https://ai.hpc.ntnu.no/stats
- **Official IDUN LLM API docs:** https://www.hpc.ntnu.no/idun/documentation/
- **Web chat (Open WebUI):** https://chat.hpc.ntnu.no
- **Data privacy:** Inference runs locally on NTNU's IDUN cluster (follow NTNU's guidelines for sensitive/confidential data).
