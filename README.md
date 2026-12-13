# ntnu-idun-proxy

A tiny, zero-dependency Node.js smart proxy for the **NTNU IDUN LLM API** (`https://llm.hpc.ntnu.no/v1`) that works identically on **macOS, Windows, and Linux** — without needing NTNU VPN or `sudo`.

- **On campus (eduroam / NTNU network):** Routes requests **directly** to `https://llm.hpc.ntnu.no` (no SSH tunnel).
- **Off campus (home / café):** Automatically opens an on-demand SSH tunnel via `login.stud.ntnu.no` with TLS/SNI verification, and closes the SSH tunnel after 3 hours idle.
- **One `baseURL` everywhere:** Point OpenCode, Cursor, Cline, Continue, or any OpenAI-compatible client to `http://127.0.0.1:18443/v1`.

## Set up with your AI agent

Paste this into Claude Code, Codex, OpenCode, Cursor, or Antigravity:

> Clone this repository and follow `AGENTS.md` to set up `ntnu-idun-proxy` on my machine.

## Quick manual setup

1. **Requirements:** Node.js >= 18, `ssh`, and an NTNU IDUN API key from [ai.hpc.ntnu.no/api-key](https://ai.hpc.ntnu.no/api-key).
2. **SSH alias** (for off-campus use) in `~/.ssh/config`:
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
   node idun-proxy.mjs on
   node idun-proxy.mjs status
   node idun-proxy.mjs off
   ```
5. **Configure OpenCode** using [`examples/opencode.json`](examples/opencode.json).

## Configuration (optional env vars)

| Variable | Default | Description |
| --- | --- | --- |
| `IDUN_SSH_HOST` | `ntnu` | SSH host alias in `~/.ssh/config` |
| `IDUN_LOCAL_PORT` | `18443` | Local HTTP proxy port (`SSH_PORT` uses `+1`) |
| `IDUN_IDLE_HOURS` | `3` | Auto-close SSH tunnel after N idle hours |

## Links

- Official NTNU HPC / IDUN docs: https://www.hpc.ntnu.no/idun/
- Generate API key: https://ai.hpc.ntnu.no/api-key
