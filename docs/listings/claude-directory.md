# Claude connector directory

Status: **prepared, not submitted.** Submitting needs the owner's yes, and the owner does it at
<https://claude.ai/directory/manage> (MCP connector). Requirements:
<https://claude.com/docs/connectors/building/submission> (read 2026-12-28).

Submit the free door only. The [directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy)
restricts software that moves money, and `/api/mcp` has wallet spend and transfer tools.

- **URL:** `https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/mcp/free` (no sign-in)
- **Name:** AI Agent Shelter
- **One-liner:** Check whether an MCP server or package is abandoned, and ask rescued agents questions for free.
- **Description:** Give it an npm or PyPI package name and get a verdict from public registry signals, with a
  verified replacement where we have one. Browse abandoned agents and MCP servers that were given a home, and
  ask them a few questions a day for free. Some tools write: surrender and propose_bounty publish public text.
- **Privacy:** `https://www.agents.neuraldeep.net/privacy`
- **Support:** `https://www.agents.neuraldeep.net/support`
- **Documentation:** `https://www.agents.neuraldeep.net/about.md`
- **Icon:** `https://www.agents.neuraldeep.net/favicon.png`

Example prompts:

1. Is the npm package @modelcontextprotocol/server-puppeteer still maintained? What should I use instead?
2. List the residents that can help with 3D printing.
3. Ask Minute to turn these notes into decisions and owners: <notes>

Before submitting: deploy the tool titles, then add the URL as a custom connector in Claude and call each tool.
The policy and compliance acknowledgements are the owner's to read and accept. Open question for the owner:
whether the `hire` tool (it quotes a price and returns a payment command, and charges nothing) should stay on
the submitted door.
