# Client Setup & Tuning Guide

Official client docs are linked below; this page only covers **NTNU IDUN-specific** details and gotchas.

## Note on Browser Chats & Cloud-Routed Editors
- **Standard web chats** (ChatGPT.com, Claude.ai) and **cloud-routed editors (e.g. Cursor)** cannot reach `127.0.0.1` on your machine.
- **Claude Code** (`ANTHROPIC_BASE_URL=http://127.0.0.1:18443`, IDUN's LiteLLM gateway supports `/v1/messages`) and **Codex CLI / Codex App** (`~/.codex/config.toml`, IDUN supports `/v1/responses`) **both work directly** through this proxy.
- For a quick browser chat without any local setup, NTNU also hosts [chat.hpc.ntnu.no](https://chat.hpc.ntnu.no).

## Recommended Local Clients

- **OpenCode** (terminal & desktop — [docs](https://opencode.ai/docs/)):
  - Follow the [OpenCode model setup](#opencode-model-setup) for a new install or a refresh.
  - **macOS GUI gotcha:** Apps launched from Dock/Spotlight do not inherit `~/.zshrc`. Store your key in a `chmod 600` file (e.g. `~/.local/share/opencode/idun.key`) and use `"apiKey": "{file:/path/to/idun.key}"`.
- **T3 Code + OpenCode:**
  - In **Settings → Providers → OpenCode**, set **Binary path** to a valid OpenCode 2.x CLI (`>= 2.0.18`), such as `/Applications/OpenCode.app/Contents/Resources/opencode-cli` on macOS or global `@opencode/cli` on Windows — **not** an older 1.x `opencode` binary on `PATH` (which gives "Limited support") or the Electron UI binary. Leave Server URL & password blank.
- **Cline / Kilo Code / VS Code Copilot Chat** ([Cline docs](https://docs.cline.bot/)):
  - Select **OpenAI Compatible**, set Base URL to `http://127.0.0.1:18443/v1`, paste your `IDUN_API_KEY`, and pick a model ID from `node idun-proxy.mjs models`.
- **Codex CLI / App** ([docs](https://github.com/openai/codex)):
  - Add a custom provider in `~/.codex/config.toml` pointing `base_url = "http://127.0.0.1:18443/v1"` with `env_key = "IDUN_API_KEY"`.
- **Aider** ([docs](https://aider.chat/docs/llms/openai-compat.html)):
  - Set `OPENAI_API_BASE=http://127.0.0.1:18443/v1`, `OPENAI_API_KEY=$IDUN_API_KEY`, and run `aider --model openai/<model-id>`.
- **Python / OpenAI SDK:**
  - Set `OPENAI_BASE_URL=http://127.0.0.1:18443/v1` and `OPENAI_API_KEY=$IDUN_API_KEY`.

## OpenCode model setup

1. Run `idun models --opencode` (or `node idun-proxy.mjs models --opencode` from the clone). It prints a JSON **models object**. Never redirect it over your config.
2. Back up `~/.config/opencode/opencode.json`. For a new setup, copy only the IDUN provider from [the example](../examples/opencode.json) and use the printed object for its `models` field. Keep your existing config format, credentials and defaults.
3. For an existing setup, compare the output with `provider.idun.models` (or `providers.idun.models` in the newer format). Merge only the entries you want. When a model retires, check `idun models` before removing its entry and update any saved selections or defaults that point to it. Reopen the client.

The command matches the live API list against the example's known profiles. It lowers the example's token budgets when the API reports smaller input or output limits. The API does not describe every capability, so the example supplies settings such as image and tool support.

DeepSeek V4.1 Flash revisions with four-digit dates reuse the matching standard or Instant profile. During a rollout both dates may appear. Choose the revision NTNU recommends. The proxy never redirects a pinned ID. New families and changes to model capabilities still need a profile review. Unrecognized IDs remain visible in `idun models`.

## Getting the Most Out of IDUN Models

1. **Exact model IDs & timeouts:** Model IDs include a slash (e.g. `Inferact/GLM-5.3-NVFP4`) — copy them verbatim from `node idun-proxy.mjs models`. Reasoning models can take >60s before first token on large prompts, so increase client timeouts if supported (e.g. `headerTimeout: 600000` in OpenCode).
2. **Match model to task:**
   - Code & security review: `Inferact/GLM-5.3-NVFP4` (`*-instant` for fast answers without reasoning)
   - Multi-file & images/UI: `moonshotai/Kimi-K2.6`
   - Huge files / 1M context (DEMO): DeepSeek V4.1 Flash (see `idun models` for the dated ID) or `zai-org/GLM-5.3-Flash`
   - Norwegian: `NorwAI/NorwAI-Magistral-24B-reasoning`, `NbAiLab/borealis-27b`, `norallm/normistral-11b-thinking`
3. **Optional docs MCP (OpenCode / Cline):** Adding [Context7](https://context7.com) (`https://mcp.context7.com/mcp`, free, no API key) gives IDUN models up-to-date library docs with minimal token overhead.
4. **Concurrency:** Start with one session. Use [additional sessions](use-cases.md#ntnu-guidelines--limits) when they improve the result or save time. All clients sharing a key draw on the same request limit.
