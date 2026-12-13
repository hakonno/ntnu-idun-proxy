# AGENTS.md

Instructions for AI coding agents helping a user set up `ntnu-idun-proxy`.

## Safety & Boundaries
- **INSPECT FIRST:** Check OS, `node -v` (>= 18), existing `~/.ssh/config`, and whether `IDUN_API_KEY` is already set before changing anything.
- **ASK FIRST:** Before modifying `~/.ssh/config`, shell profiles (`~/.zshrc`, `~/.bashrc`, Windows env), OpenCode/editor configs, or installing a background LaunchAgent/startup task, show the exact planned change and ask for confirmation.
- **NEVER:** Write `IDUN_API_KEY` into any git-tracked file, print the user's API key in chat, or copy private SSH keys between machines.

## Setup Workflow
1. **Verify prerequisites:** Confirm Node.js >= 18 and `ssh` are available.
2. **SSH access to NTNU (for off-campus use):**
   - Ask the user for their NTNU username (if not already in `~/.ssh/config`).
   - If `~/.ssh/id_ed25519_ntnu` does not exist, offer to generate it and guide the user to authorize it (requires their NTNU password once):
     - **macOS/Linux:** `ssh-copy-id -i ~/.ssh/id_ed25519_ntnu.pub <user>@login.stud.ntnu.no`
     - **Windows (PowerShell):** `Get-Content $env:USERPROFILE\.ssh\id_ed25519_ntnu.pub | ssh <user>@login.stud.ntnu.no "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"`
   - Add a `Host ntnu` block to `~/.ssh/config` (`Hostname login.stud.ntnu.no`, `IdentitiesOnly yes`, `ExitOnForwardFailure yes`).
3. **API key:** Direct the user to generate a key at `https://ai.hpc.ntnu.no/api-key` and set `IDUN_API_KEY` in their shell profile or OS environment variables.
4. **Install `idun` command:**
   - **macOS/Linux:** Symlink `idun-proxy.mjs` to `~/.local/bin/idun` (`chmod +x`) and ensure `~/.local/bin` is in `PATH`.
   - **Windows:** Create `%USERPROFILE%\.local\bin\idun.cmd` containing `@echo off` and `node "<abs-path>\idun-proxy.mjs" %*`, and ensure `%USERPROFILE%\.local\bin` is in user `PATH`.
5. **Optional always-on proxy (macOS):** Offer to install a lightweight LaunchAgent running `node <abs-path>/idun-proxy.mjs proxy` so `127.0.0.1:18443` is always ready (~0% CPU idle; uses direct routing on eduroam, on-demand SSH outside campus).
6. **Configure client:** Ask which AI tool(s) the user uses (OpenCode, Cursor, Cline/Roo Code, Continue, Aider, Hermes, Python, etc.) and wire `baseURL: http://127.0.0.1:18443/v1` + `{env:IDUN_API_KEY}` into their tool (see `examples/opencode.json` for OpenCode).
7. **Verify:** Run `idun on` (or `idun status`) and confirm `Route: direct` (on campus) or `Route: ssh-tunnel` (off campus) with `Proxy API: OK`.
