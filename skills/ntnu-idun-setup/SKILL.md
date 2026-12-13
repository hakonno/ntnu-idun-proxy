---
name: ntnu-idun-setup
description: Set up the NTNU IDUN LLM API smart proxy (direct on eduroam/NTNU network, on-demand SSH tunnel off-campus) for OpenCode, Cline, Kilo Code, and any local OpenAI-compatible tool on macOS, Linux, and Windows.
---

# Skill: NTNU IDUN Smart Proxy Setup

Use this skill when the user asks to set up, configure, or troubleshoot `ntnu-idun-proxy` or access to `https://llm.hpc.ntnu.no/v1`.

1. Clone `https://github.com/hakonno/ntnu-idun-proxy` if it is not already present locally.
2. Read the repo's `AGENTS.md` and follow it exactly. It is the single source of truth for the setup workflow and its safety rules. In short:
   - take a read-only inventory of the tools and versions already installed, and show it before changing anything
   - ask before editing SSH, shell, client or startup configs
   - never upgrade or migrate existing tools without explaining the consequences
   - never ask for the API key in chat
