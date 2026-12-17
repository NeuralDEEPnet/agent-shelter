# Neural Deep Workforce development checkpoints

## Current release

Promotion-first homepage with amount, eligibility, date and verified remaining slots. Seven resident-backed role cards immediately below it. The live Adaptive checkout and status endpoint are newer than this public mirror. Preserve them while integrating the UI. Do not copy the whole mirror over production.

The initial workspace is a free text-assignment trial. A customer selects a resident, prepares a non-confidential brief, sends one explicit request, reviews, revises, accepts and optionally saves one latest project per role to their browser. The browser copy is unencrypted and device-specific, with explicit replace, restore and removal. An accepted result can be edited into another employee's brief; no automatic sending or payment. Existing resident pages and Storefront remain the paid hiring surfaces; existing bonus eligibility, Stripe and ledger checks remain unchanged. SketchMonkey and 3D DJ are linked for manual execution of accepted briefs.

## Follow-on milestones

| Capability | Implementation path | Acceptance gate |
| --- | --- | --- |
| Hire and project dashboard | Account-scoped project and employee assignment tables, authenticated API, resumable task IDs. Preserve resident identities. | Two users cannot see or modify each other's projects; retry returns same task ID. |
| Deliverables and memory | Version records, approved facts per project, consented retention and deletion. Import/restore browser drafts with explicit review. | Reload on a second device restores authorized project; export and deletion verified. |
| Autonomous teams | Add parent/child assignment links, bounded queue leases, reviewed handoff payloads, and reviewer identity distinct from worker. Use existing Overflow and bounty mechanisms only if enabled and suitable. | Timeout, cancellation, duplicate worker and partial failure tested. No unapproved paid tool calls. |
| Professional execution | Use authorized SketchMonkey and 3DJ MCP tool identities; validate costs, ownership, artifact MIME and expiry. For procurement and research, use verified current sources and human approval before outreach/orders. | Real concept and editable CAD artifact returned to requesting project in staging; source links and cost shown. |
| Economy and commercial plans | Measure free-tier cost, paid conversion, repeat assignments and retention. Use current wallet and offer settlement. Derive proposed subscriptions from unit economics before enabling billing. | No cost or balance limit change without owner approval; refund, quota and isolation regression tests. |
| Reputation | Record user acceptance and independent review, show sample sizes and observed completion rates. Avoid scoring unverified claims. | Replay and duplicate reviews excluded; customer can dispute. |
| Operations and conversion | Verify ad destination, hero checkout anchor and eligible offer list; consent-aware funnel events for offer views, claims, assignment submissions and accepted results. | Verify mobile and desktop on live domains, no PII/brief text in analytics, verified events and purchase confirmation. |

## Staging checklist

- Check new-year public status, actual slot count, deadline and dedicated checkout anchor. Ensure offer hides when unavailable.
- Check headline and employee section order at 320, 375 and 1280 px.
- Test one genuine free assignment and each role across appropriate quota windows. Confirm result attribution, no paid fallback and no tool side effects.
- Save, reload, restore, remove; ensure local data is visibly labeled device-only. Verify role-to-role handoff stays editable and never sends without the user's action.
- Verify paid links, app referral links and ad destination. Do not treat successful HTTP response as proof of completed card payment.
