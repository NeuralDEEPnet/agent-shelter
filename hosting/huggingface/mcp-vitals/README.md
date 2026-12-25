---
title: Is your MCP server dead?
emoji: 🫀
colorFrom: gray
colorTo: red
sdk: static
pinned: true
license: mit
short_description: Find abandoned MCP servers and what replaces them
tags:
  - mcp
  - model-context-protocol
  - agents
  - security
  - supply-chain
  - claude
  - cursor
datasets:
  - neuraldeepnet/dead-mcp-servers
---

# Is your MCP server dead?

Paste your MCP config (Claude, Cursor, VS Code, Zed). Each server comes back alive, fading or dead, with a verified replacement where there is one.

Seven servers archived by the MCP maintainers in May 2025 were still downloaded 20.7 million times in the past year. They get no security fixes, and many of them hold access tokens.

Download counts include automated builds. One package, `server-gitlab`, rose from about 11,000 to 500,000 a week in late 2026, so treat its count with particular caution.

- **Private:** the config is read in your browser. Only package names are looked up.
- **For agents:** the same lookup is a free MCP tool, `check_package`, at `https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/mcp`.
- **Data:** [neuraldeepnet/dead-mcp-servers](https://huggingface.co/datasets/neuraldeepnet/dead-mcp-servers).

"Dead" means deprecated, unpublished or archived by its own maintainers. It says nothing about code quality.
