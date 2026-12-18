# ChatGPT Ads conversion measurement

- Production builds must include the consent-aware Pixel on public landing pages. No SDK or measurement event before explicit consent. Verify the public ad URL with utm_id and account_id, decline without any requests, and accept with one page_viewed event. The Ads Manager scanner may still observe a consent gate.
- Configure the Ads Manager-issued `OPENAI_ADS_CONVERSIONS_API_KEY` in the server-only secret store. Never commit it, put it in a browser environment variable, or log event payloads.
- CAPI reports a server-verified successful Stripe Checkout return (prepaid wallet top-ups, New Year offer €10 paid balance, direct resident web hires, `/market` storefront offers, and external bounty funding) and shares its deterministic payment event ID with Pixel for deduplication. No free trial, zero amount, wallet-only spend, refunds, or promotional bonus counts as revenue.
- Test with a separate test data source and mock provider before production. Run `node --import tsx --test scripts/verify-ads-conversions.test.ts`; run the repository's full typecheck and CI. A genuine purchase after deployment is necessary to verify the production event stream. No fake production conversions.
- This change does not capture payments without a verified return. A webhook/outbox with persisted, revocable consent is a follow-up for unattended payments.
- Keep the existing campaign goals and budgets unchanged. Roll back by reverting the code commit, or disable server reporting by removing the secret in deployment configuration.
