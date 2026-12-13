# AGENTS.md

Instructions for AI coding agents helping a user set up `ntnu-idun-proxy`.

## Safety & Boundaries
- **INSPECT FIRST:** Check OS, `node -v` (>= 18), existing `~/.ssh/config`, and whether `IDUN_API_KEY` is already set before changing anything.
- **ASK FIRST:** Before modifying `~/.ssh/config`, shell profiles (`~/.zshrc`, `~/.bashrc`, Windows env), OpenCode/editor configs, or installing a background LaunchAgent/startup task, show the exact planned change and ask for confirmation.
- **NEVER:** Write `IDUN_API_KEY` into any git-tracked file, print the user's API key in chat, or copy private SSH keys between machines.

## Setup Workflow
1. **Inspect & skip what's already done:** Users may already have an API key, SSH key, or partial setup. Check Node.js >= 18, `ssh`, `which idun`, `~/.ssh/config`, and `IDUN_API_KEY` first, and only run the steps that are missing.
2. **SSH access to NTNU (for off-campus use):**
   - Ask the user for their NTNU username (if not already in `~/.ssh/config`).
   - If `~/.ssh/id_ed25519_ntnu` does not exist, offer to generate it and guide the user to authorize it (requires their NTNU password once):
     - **macOS/Linux:** `ssh-copy-id -i ~/.ssh/id_ed25519_ntnu.pub <user>@login.stud.ntnu.no`
     - **Windows (PowerShell):** `Get-Content $env:USERPROFILE\.ssh\id_ed25519_ntnu.pub | ssh <user>@login.stud.ntnu.no "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"`
   - Add a `Host ntnu` block to `~/.ssh/config` (`Hostname login.stud.ntnu.no`, `User <user>`, `IdentityFile ~/.ssh/id_ed25519_ntnu`, `IdentitiesOnly yes`, `ExitOnForwardFailure yes`) and verify with `ssh -o BatchMode=yes ntnu echo OK`. *(If the user sets a passphrase on the key, remind them to load it into `ssh-agent` so `BatchMode=yes` works.)*
3. **API key:** Ask if the user already has an IDUN API key.
   - **If not yet:** Remind them to read and follow NTNU's official guidelines at `https://www.hpc.ntnu.no/idun/documentation/` first, then give them `https://ai.hpc.ntnu.no/api-key` to request a key (note that it arrives by NTNU email after a while). Offer to finish setting up SSH and the proxy now so everything is ready once the email arrives.
   - **Once they have it:** Guide them to store it safely in `IDUN_API_KEY` (shell profile / OS env var) or a `chmod 600` key file — never in git. *(macOS gotcha: GUI apps launched from Dock/Spotlight do not inherit `~/.zshrc`; for OpenCode on macOS, `{file:~/.local/share/opencode/idun.key}` with `chmod 600` avoids missing-env issues. The proxy itself forwards the client's `Authorization` header and does not need `IDUN_API_KEY`.)*
4. **Install `idun` command:**
   - **macOS/Linux:** Symlink `idun-proxy.mjs` to `~/.local/bin/idun` (`chmod +x`) and ensure `~/.local/bin` is in `PATH`.
   - **Windows:** Create `%USERPROFILE%\.local\bin\idun.cmd` containing `@echo off` and `node "<abs-path>\idun-proxy.mjs" %*`, and ensure `%USERPROFILE%\.local\bin` is in user `PATH`.
5. **Optional always-on proxy:** Offer to run `idun-proxy.mjs proxy` automatically at login so `127.0.0.1:18443` is always ready (~0% CPU idle; direct on eduroam, on-demand SSH off-campus):
   - **macOS:** LaunchAgent (`~/Library/LaunchAgents/...plist`).
   - **Linux:** systemd user service (`~/.config/systemd/user/idun-proxy.service`).
   - **Windows:** Scheduled Task at logon (`schtasks` / Task Scheduler) running `node "<abs-path>\idun-proxy.mjs" proxy` hidden.
6. **Configure client or use case:** Check which local AI tools are already installed (e.g. `opencode`, `codex`, `claude`, `aider`, VS Code) and ask one concrete question: which installed tool(s) they want to wire IDUN into — or if they only want the local proxy endpoint (`http://127.0.0.1:18443/v1`) for Python/scripts/prototypes. Always **merge** (never blindly overwrite) existing configs. Read `docs/clients.md` for client-specific setup/gotchas, or `docs/use-cases.md` for Python/RAG/OCR/batch recipes and NTNU usage limits.
7. **Verify:** Run `idun on` (or `idun status` in a shell with `IDUN_API_KEY` loaded) and confirm `Route: direct` (on campus) or `Route: ssh-tunnel` (off campus) with `Proxy API: OK`.
