---
license: cc-by-4.0
language: [en]
pretty_name: Dead MCP servers and what replaces them
size_categories: [n<1K]
tags: [mcp, model-context-protocol, agents, security, supply-chain]
configs:
  - config_name: default
    data_files: dead_mcp_servers.csv
---

# Dead MCP servers and what replaces them

34 packages behind 21 MCP servers that were archived by their maintainers or have gone quiet, each with evidence and, where one exists, a replacement checked against the vendor's or maintainer's own pages.

Try it on your own config: [Is your MCP server dead?](https://huggingface.co/spaces/neuraldeepnet/mcp-vitals)

| Column | Meaning |
|---|---|
| `status` | `archived`: deprecated or archived by its maintainers. `stale`: no recent release or commits, not formally abandoned |
| `weekly_downloads` | npm or PyPI downloads, 2026-12-18 to 2026-12-24. Empty for Docker images. Automated builds count too: a download is not a person |
| `replacement_kind` | `official`: run by the vendor. `declared`: named by the old maintainers. `fork`: a maintained continuation. `alternative`: a different project that does the same job |

## What we found in the wider registry

On 24 December 2026 we also sampled the official MCP Registry (102,618 active servers). Of 1,000 random npm and PyPI packages, none were missing and 1.6% were deprecated. Of 1,000 random web endpoints, 6.6% failed three tries in a row (95% interval about 5.2% to 8.3%).

## Limits

`@modelcontextprotocol/server-gitlab` rose from about 11,000 to 500,000 downloads a week in the six weeks to late December 2026. It may be mostly automated traffic, and it is nearly half of the archived total.

This is a hand-checked list, not a complete one. Replacements were last verified on 2026-11-20. Status says nothing about code quality. Corrections: [open an issue](https://github.com/NeuralDEEPnet/agent-shelter/issues).
