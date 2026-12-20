---
name: ntnu-idun-setup
description: Set up Unofficial IDUN Proxy, a community tool for the NTNU IDUN LLM API, for OpenCode, Cline, Kilo Code, and other local OpenAI-compatible tools on macOS, Linux, and Windows.
---

# Skill: Unofficial IDUN Proxy Setup

Use this skill when the user asks to set up, configure, or troubleshoot `ntnu-idun-proxy` or access to `https://llm.hpc.ntnu.no/v1`.

1. Read the [setup instructions](../../AGENTS.md) for this release before making changes. For a new installation, check the [latest stable release](https://github.com/hakonno/ntnu-idun-proxy/releases/latest). A clone is optional.
2. Identify the use case, existing command, service and client. Present the read-only inventory. Keep working installations in place unless the user explicitly wants to switch.
3. Follow the setup instructions for the chosen version. Go is recommended for new installations. Ask before downloading software, changing settings or restarting anything. Let the user enter secrets locally.
4. Check the proxy and help the user verify their own client separately.
