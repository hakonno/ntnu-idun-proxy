---
name: ntnu-idun-setup
description: Set up the NTNU IDUN LLM API smart proxy (direct on eduroam/NTNU network, on-demand SSH tunnel off-campus) for OpenCode and OpenAI-compatible tools on macOS, Linux, and Windows.
---

# Skill: NTNU IDUN Smart Proxy Setup

Use this skill when the user asks to set up, configure, or troubleshoot `ntnu-idun-proxy` or access to `https://llm.hpc.ntnu.no/v1`.

## Rules
- Follow the safety boundaries and step-by-step workflow in `AGENTS.md` at the repository root.
- Never hardcode or commit `IDUN_API_KEY` or personal NTNU usernames.
- Always verify with `idun status` after setup.
