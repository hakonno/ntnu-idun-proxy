# Client Setup Guide

Use `idun` for the installed command, `node idun-proxy.mjs` for the script, or [the native executable](migration.md) from your checkout.

The proxy listens on your computer. A client that sends requests from a remote server cannot reach your local `127.0.0.1` address. For browser chat, use [NTNU’s web chat](https://chat.hpc.ntnu.no).

## Connecting local clients

- **OpenCode** (terminal & desktop — [docs](https://opencode.ai/docs/)):
  - Follow the [OpenCode model setup](#opencode-model-setup) for a new install or a refresh.
  - **macOS GUI gotcha:** Apps launched from Dock/Spotlight do not inherit `~/.zshrc`. Store your key in a `chmod 600` file (e.g. `~/.local/share/opencode/idun.key`) and use `"apiKey": "{file:/path/to/idun.key}"`.
- **T3 Code + OpenCode:**
  - In **Settings → Providers → OpenCode**, set **Binary path** to a valid OpenCode 2.x CLI (`>= 2.0.18`), such as `/Applications/OpenCode.app/Contents/Resources/opencode-cli` on macOS or global `@opencode/cli` on Windows — **not** an older 1.x `opencode` binary on `PATH` (which gives "Limited support") or the Electron UI binary. Leave Server URL & password blank.
- **Cline / Kilo Code / VS Code Copilot Chat** ([Cline docs](https://docs.cline.bot/)):
  - Select **OpenAI Compatible**, set Base URL to `http://127.0.0.1:18443/v1`, paste your `IDUN_API_KEY`, and pick a model ID from `idun models`.
- **Codex CLI** — [Configure IDUN as a custom provider](#codex-cli).
- **Claude Code** ([NTNU’s configuration example](https://www.hpc.ntnu.no/idun/documentation/ai-coding-assistant-and-large-language-models-llms-on-idun/)):
  - Follow NTNU’s Claude Code example with `ANTHROPIC_BASE_URL` set to `http://127.0.0.1:18443`. Claude Code adds `/v1/messages` itself. Use your IDUN key for `ANTHROPIC_AUTH_TOKEN` and a current IDUN model ID for `ANTHROPIC_MODEL`.
- **Python / OpenAI SDK and Aider** — [set up a terminal session](#python-and-aider).

## Python and Aider

In a dedicated terminal with `IDUN_API_KEY` set, select the base URL for your client. These settings affect other tools launched from this terminal. Close it when you are done.

**macOS/Linux (bash or zsh)**
```sh
export OPENAI_API_KEY="$IDUN_API_KEY"
export OPENAI_BASE_URL=http://127.0.0.1:18443/v1  # Python
export OPENAI_API_BASE=http://127.0.0.1:18443/v1  # Aider
```

**Windows (PowerShell)**
```powershell
$env:OPENAI_API_KEY = $env:IDUN_API_KEY
$env:OPENAI_BASE_URL = "http://127.0.0.1:18443/v1"  # Python
$env:OPENAI_API_BASE = "http://127.0.0.1:18443/v1"  # Aider
```

Run your script or start [Aider](https://aider.chat/docs/llms/openai-compat.html) with `aider --model openai/<model-id>`, replacing `<model-id>` with an ID from `idun models`. For Python, you can also [pass the base URL and read the key from the environment in your code](use-cases.md) without setting any `OPENAI_*` variables.

## Codex CLI

Add this [custom provider](https://developers.openai.com/codex/config-advanced/) to `~/.codex/config.toml`, keeping your existing settings. If you already have a `[model_providers.idun]` section, update it in place.

```toml
[model_providers.idun]
name = "IDUN"
base_url = "http://127.0.0.1:18443/v1"
env_key = "IDUN_API_KEY"
wire_api = "responses"
```

In the terminal where you set `IDUN_API_KEY`, replace `<model-id>` with a full ID from `idun models`. This selects IDUN for one session without changing the default provider.

```sh
codex -c 'model_provider="idun"' -m "<model-id>"
```

## OpenCode model setup

1. Run `idun models --opencode` (or `node idun-proxy.mjs models --opencode` from the clone). It prints a JSON **models object**. Never redirect it over your config.
2. Back up `~/.config/opencode/opencode.json`. For a new setup, copy only the IDUN provider from [the example](../examples/opencode.json) and use the printed object for its `models` field. Keep your existing config format, credentials and defaults.
3. For an existing setup, compare the output with `provider.idun.models` (or `providers.idun.models` in the newer format). Merge only the entries you want. When a model retires, check `idun models` before removing its entry and update any saved selections or defaults that point to it. Reopen the client.

The command matches the live API list against the example's known profiles. It lowers the example's token budgets when the API reports smaller input or output limits. The API does not describe every capability, so the example supplies settings such as image and tool support.

DeepSeek V4.1 Flash revisions with four-digit dates reuse the matching standard or Instant profile. During a rollout both dates may appear. Choose the revision NTNU recommends. The proxy never redirects a pinned ID. New families and changes to model capabilities still need a profile review. Unrecognized IDs remain visible in `idun models`.

## Model IDs, timeouts and request limits

- Copy the full model ID from `idun models`, including the prefix before the slash.
- Models with the `-instant` suffix have reasoning disabled.
- Large prompts can take over a minute to return the first token. If your client times out while waiting for response headers, check its timeout setting. The OpenCode example uses `headerTimeout: 600000` (10 minutes).
- [NTNU's request limit](use-cases.md#ntnu-guidelines--limits) applies to all clients using the same API key.
