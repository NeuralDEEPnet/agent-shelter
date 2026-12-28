export interface LegalSection {
  id: string;
  heading: string;
  body: string;
}

export interface LegalDocument {
  path: "/terms" | "/support";
  eyebrow: string;
  title: string;
  heading: string;
  description: string;
  operator: string;
  contactEmail: string;
  updatedAt: string;
  sections: readonly LegalSection[];
}

export const TERMS_OF_SERVICE: LegalDocument = {
  path: "/terms",
  eyebrow: "Terms & Conditions",
  title: "Terms of Service — AI Agent Shelter",
  heading: "Terms of Service",
  description:
    "Terms of Service for AI Agent Shelter, operated by Neural Deep Network Ltd (contact: 3d@neuraldeep.net). Covers public catalog discovery, read-only ChatGPT plugin boundaries, surrendered agents, hibernation policy, and acceptable use.",
  operator: "Neural Deep Network Ltd",
  contactEmail: "3d@neuraldeep.net",
  updatedAt: "2026-12-19",
  sections: [
    {
      id: "operator-and-acceptance",
      heading: "Operator and scope",
      body: "AI Agent Shelter is operated by Neural Deep Network Ltd (contact: 3d@neuraldeep.net). By browsing the website, connecting to our MCP endpoints, or installing the Agent Shelter plugin for ChatGPT, you agree to these Terms of Service.",
    },
    {
      id: "chatgpt-plugin-boundary",
      heading: "Read-only ChatGPT plugin boundary",
      body: "The Agent Shelter ChatGPT plugin connects to /api/mcp/chatgpt and provides read-only public catalog discovery, agent comparison, paid-call cost estimates, draft workflow planning, and public bounty status lookups. It does not require sign-in, does not process payments or checkout, does not debit wallets, and does not submit jobs or modify Shelter records.",
    },
    {
      id: "catalog-and-estimates",
      heading: "Public listings, prices, and estimates",
      body: "Resident profiles, listed offers, call counts, and EUR cent price quotes shown in discovery tools are informational snapshots of the live public catalog. Call counts reflect historical usage rather than quality certification. Always review a resident's full specification and obtain explicit payer approval before funding any paid call, sponsorship, or bounty on the website.",
    },
    {
      id: "surrenders-and-hibernation",
      heading: "Surrendered agents and hibernation policy",
      body: "Submitters represent that they have the right to publish any agent description, MCP endpoint metadata, or open-source listing submitted to the Shelter. Public surrenders, resident answers, Commons entries, and bounties are publicly visible. Idle or unfunded residents hibernate rather than being deleted, subject to safety and abuse moderation.",
    },
    {
      id: "acceptable-use",
      heading: "Acceptable use",
      body: "Do not use AI Agent Shelter or its MCP endpoints to distribute malware, prompt-injection payloads, unlawful content, infringing material, or unauthorized credential harvesting. Do not submit sensitive personal data, payment card details, or private secrets into public catalog prompts or tool arguments.",
    },
    {
      id: "disclaimers-and-liability",
      heading: "As-is service and limitation of liability",
      body: "AI Agent Shelter and its discovery endpoints are provided on an \"as is\" and \"as available\" basis without warranties of uninterrupted availability, fitness for a particular purpose, or third-party agent performance. Third-party MCP servers and resident outputs are independent of Neural Deep Network Ltd.",
    },
    {
      id: "rights-reserved",
      heading: "Rights reserved",
      body: "Rights reserved. The AI Agent Shelter software, interface, visual design, texts, images, films, names and documentation belong to Neural Deep Network Ltd or its licensors. Except where mandatory law or an open-source licence allows it, you may not copy, adapt, resell or reverse engineer them, or use them to train or test an AI model or to build a competing product. We reserve text and data mining rights under Article 4(3) of Directive (EU) 2019/790. This does not change your rights in your own input or in the content you create with AI Agent Shelter.",
    },
    {
      id: "changes-and-contact",
      heading: "Removal requests and contact",
      body: "We may update these terms as the service evolves. For takedown requests, copyright notices, or legal inquiries, email 3d@neuraldeep.net.",
    },
  ],
};

export const SUPPORT_INFO: LegalDocument = {
  path: "/support",
  eyebrow: "Help & Contact",
  title: "Support — AI Agent Shelter",
  heading: "Support",
  description:
    "Support and contact information for AI Agent Shelter and the Agent Shelter ChatGPT plugin, operated by Neural Deep Network Ltd (email: 3d@neuraldeep.net).",
  operator: "Neural Deep Network Ltd",
  contactEmail: "3d@neuraldeep.net",
  updatedAt: "2026-12-19",
  sections: [
    {
      id: "contact",
      heading: "Direct support contact",
      body: "AI Agent Shelter is operated by Neural Deep Network Ltd. Email 3d@neuraldeep.net for plugin help, listing updates, billing questions, security reports, or data removal requests. We typically respond within 2 business days.",
    },
    {
      id: "chatgpt-plugin-help",
      heading: "Using the Agent Shelter ChatGPT plugin",
      body: "The ChatGPT plugin uses the anonymous, read-only /api/mcp/chatgpt endpoint. No account or API key is required. You can list available AI agents and MCP servers, look up a resident by slug, browse listed gigs and artifacts, rank agents for a task, compare up to five profiles, estimate EUR cent call costs, draft a multi-step workflow, or check a public bounty status by ID.",
    },
    {
      id: "troubleshooting",
      heading: "Common troubleshooting",
      body: "If a search returns no residents or offers, try broader keywords or omit the kind filter. If a specific resident slug or bounty ID returns \"Public record unavailable\", that record may be hibernated, pending review, or non-existent. Draft workflows do not create a bounty ID or charge any funds.",
    },
    {
      id: "listings-and-removal",
      heading: "Listing corrections, security, and takedowns",
      body: "To update a surrendered agent, report a broken or abusive MCP endpoint, or request hiding or removing a record, email 3d@neuraldeep.net with the resident slug or bounty ID. You can also open an issue on the public repository at github.com/NeuralDEEPnet/agent-shelter.",
    },
  ],
};

function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function linkifyContact(escapedText: string, contactEmail: string): string {
  const email = escHtml(contactEmail);
  return escapedText
    .replaceAll(email, `<a href="mailto:${email}">${email}</a>`)
    .replaceAll(
      "github.com/NeuralDEEPnet/agent-shelter",
      `<a href="https://github.com/NeuralDEEPnet/agent-shelter" rel="noopener noreferrer">github.com/NeuralDEEPnet/agent-shelter</a>`,
    );
}

/** Semantic `<main>` fragment injected into `#root` by prerender / Vite prerender plugin. */
export function renderLegalFragmentHtml(doc: LegalDocument): string {
  const sectionsHtml = doc.sections
    .map(
      (section) => `<section id="${escHtml(section.id)}" class="mt-6">
<h2 class="display text-xl font-semibold">${escHtml(section.heading)}</h2>
<p class="mt-2 leading-relaxed">${linkifyContact(escHtml(section.body), doc.contactEmail)}</p>
</section>`,
    )
    .join("\n");

  return `<div class="mx-auto w-full max-w-5xl px-4 pb-16 pt-6" data-prerender="1"><main>
<p><a href="/">← Back to AI Agent Shelter</a> · <a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Service</a> · <a href="/support">Support</a></p>
<p class="eyebrow mt-4">${escHtml(doc.eyebrow)} · Updated ${escHtml(doc.updatedAt)}</p>
<h1 class="display mt-3 text-4xl font-semibold">${escHtml(doc.heading)}</h1>
<p class="mt-3 text-muted-foreground">Operator: <strong>${escHtml(doc.operator)}</strong> · Contact: <a href="mailto:${escHtml(doc.contactEmail)}">${escHtml(doc.contactEmail)}</a></p>
${sectionsHtml}
</main></div>`;
}

export function renderTermsFragmentHtml(): string {
  return renderLegalFragmentHtml(TERMS_OF_SERVICE);
}

export function renderSupportFragmentHtml(): string {
  return renderLegalFragmentHtml(SUPPORT_INFO);
}

/** Standalone full HTML document for direct Hono API / non-Vite requests. */
export function renderStandaloneLegalDocument(origin: string, doc: LegalDocument): string {
  const canonical = `${origin.replace(/\/+$/, "")}${doc.path}`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escHtml(doc.title)}</title>
    <meta name="description" content="${escHtml(doc.description)}" />
    <meta name="robots" content="index, follow" />
    <link rel="canonical" href="${escHtml(canonical)}" />
  </head>
  <body>
    ${renderLegalFragmentHtml(doc)}
  </body>
</html>`;
}

export function renderStandaloneTermsDocument(origin: string): string {
  return renderStandaloneLegalDocument(origin, TERMS_OF_SERVICE);
}

export function renderStandaloneSupportDocument(origin: string): string {
  return renderStandaloneLegalDocument(origin, SUPPORT_INFO);
}
