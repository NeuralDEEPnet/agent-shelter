# MPPScan and the mpp.dev service list

Status: **prepared, not submitted.** Registration publishes a listing that agents can call and pay for, so it
needs the owner's yes.

## MPPScan (no pull request, listed at once)

1. Deploy the `x-guidance` and `price` / `protocols` fields, then check `/openapi.json` on the serving origin.
2. Register `https://agent-shelter-neuraldeepnet.on.adaptive.ai` at <https://mppscan.com/register>.

Spec: <https://www.mppscan.com/discovery/spec> (read 2026-12-28). Its examples use USD and we charge EUR, so
acceptance of EUR is not verified.

## mpp.dev service list (curated, pull request)

The list is a pull request adding an entry to `schemas/services.ts` in <https://github.com/tempoxyz/mpp>; read
its current contributing guide first. Maintainers may decline services that duplicate others. Of 145 services
on 2026-12-27 none was this one. An earlier Stripe directory request was emailed (see
`stripe-directory-email.md`).
