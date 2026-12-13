---
name: ntnu-idun-setup
description: Set up the NTNU IDUN LLM API smart proxy (direct on eduroam/NTNU network, on-demand SSH tunnel off-campus) for OpenCode, Cline, Kilo Code, and any local OpenAI-compatible tool on macOS, Linux, and Windows.
---

# Skill: NTNU IDUN Smart Proxy Setup

Use this skill when the user asks to set up, configure, or troubleshoot `ntnu-idun-proxy` or access to `https://llm.hpc.ntnu.no/v1`.

## Safety & Boundaries
- **INSPECT FIRST:** Check OS, `node -v` (>= 18), `ssh`, `which idun`, `~/.ssh/config`, and `IDUN_API_KEY` before changing anything. Skip steps that are already done.
- **ASK FIRST:** Show the exact planned change and ask for confirmation before modifying `~/.ssh/config`, shell profiles, client configs, or background startup services.
- **NEVER:** Write `IDUN_API_KEY` into any git-tracked file, print it in chat, or copy private SSH keys between machines.

## Workflow
1. Clone `https://github.com/hakonno/ntnu-idun-proxy` if not already present locally.
2. **SSH (off-campus):** Generate `~/.ssh/id_ed25519_ntnu` if missing, authorize it on `<user>@login.stud.ntnu.no`, add `Host ntnu` to `~/.ssh/config`, and verify with `ssh -o BatchMode=yes ntnu echo OK`.
3. **API key:** If the user doesn't have one yet, remind them to read `https://www.hpc.ntnu.no/idun/documentation/` and request a key at `https://ai.hpc.ntnu.no/api-key` (arrives via NTNU email). Store safely in `IDUN_API_KEY` or a `chmod 600` file (recommended for macOS GUI apps).
4. **Install `idun`:** Link `idun-proxy.mjs` into `~/.local/bin/idun` (macOS/Linux) or `%USERPROFILE%\.local\bin\idun.cmd` (Windows). Optionally offer always-on `proxy` mode (LaunchAgent / systemd / Task Scheduler).
5. **Configure client or use case:** Check which local AI tools are already installed (`opencode`, `codex`, `claude`, `aider`, VS Code) and ask which installed tool(s) to wire IDUN into — or whether they only want the local proxy endpoint (`http://127.0.0.1:18443/v1`) for scripts/apps. Always **merge** existing configs; consult `docs/clients.md` or `docs/use-cases.md` if needed.
6. **Verify:** Run `idun on` / `idun status` and confirm `Route: direct` or `Route: ssh-tunnel` with `Proxy API: OK`.
