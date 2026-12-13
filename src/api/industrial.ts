import { enrollment } from "./industrialCheckout";
import {
  configuredProvider,
  enclosureJob,
  type Provider,
} from "./industrialProviders";
import { meteredJob } from "./industrialMeter";
import { enclosureInput } from "./industrialProfiles";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createHash } from "node:crypto";
import { z } from "zod";
import { db } from "@/api/db";
import { NEURALDEEP_CATALOG_SKU_CENTS as catalog } from "@/api/services/payments";

import {
  fitInput as input,
  fitReport,
  profiles,
  profile,
} from "./industrialProfiles";
const sku = "NDN3DJMAKERM";
const plan = {
  sku,
  monthlyEurCents: catalog[sku].cents,
  checks: 100,
  profiles,
  testOnly: true,
};
const binding = z.object({
  profiles: z.array(profile).optional(),
  customer: z.string().regex(/^cus_[a-zA-Z0-9]+$/),
  subscription: z
    .string()
    .regex(/^sub_[a-zA-Z0-9]+$/)
    .optional(),
  allowCheckout: z.boolean().optional(),
  price: z.string().regex(/^price_[a-zA-Z0-9]+$/),
});
const config = z.object({
  returnUrl: z.url({ protocol: /^https$/ }).optional(),
  key: z.string().regex(/^[sr]k_test_[a-zA-Z0-9]+$/),
  agents: z.record(z.string().regex(/^[a-f0-9]{64}$/), binding),
});
const paid = z.object({
  id: z.string(),
  customer: z.string(),
  livemode: z.literal(false),
  status: z.literal("active"),
  current_period_start: z.number().int(),
  current_period_end: z.number().int(),
  cancel_at_period_end: z.boolean(),
  items: z.object({
    has_more: z.literal(false),
    data: z
      .array(
        z.object({
          quantity: z.literal(1),
          price: z.object({
            id: z.string(),
            currency: z.literal("eur"),
            unit_amount: z.literal(plan.monthlyEurCents),
            recurring: z.object({
              interval: z.literal("month"),
              interval_count: z.literal(1),
            }),
          }),
        }),
      )
      .length(1),
  }),
  latest_invoice: z.object({
    status: z.literal("paid"),
    customer: z.string(),
    subscription: z.string(),
    currency: z.literal("eur"),
    amount_paid: z.number().min(plan.monthlyEurCents),
    lines: z.object({
      data: z.array(
        z.object({
          price: z.object({ id: z.string() }).nullable(),
          proration: z.boolean(),
          period: z.object({ start: z.number(), end: z.number() }),
        }),
      ),
    }),
  }),
});

export function industrialRoutes(
  settings: unknown = {
    key: process.env.INDUSTRIAL_STRIPE_TEST_KEY,
    returnUrl: process.env.INDUSTRIAL_CHECKOUT_RETURN_URL,
    agents: (() => {
      try {
        return JSON.parse(process.env.INDUSTRIAL_AGENTS ?? "{}");
      } catch {
        return null;
      }
    })(),
  },
  transport: typeof fetch = fetch,
  provider: Provider | undefined = configuredProvider(),
) {
  const app = new Hono();
  const cfg = config.safeParse(settings);
  app.get("/plan", (c) => c.json({ ...plan, enclosureEnabled: !!provider }));
  app.use("*", bodyLimit({ maxSize: 4096 }));
  app.on(
    ["GET", "POST"],
    ["/usage", "/fit", "/enclosure", "/checkout"],
    async (c) => {
      c.header("Cache-Control", "no-store");
      if (c.req.method !== (c.req.path.endsWith("/usage") ? "GET" : "POST"))
        return c.body(null, 405);
      if (!cfg.success) return c.json({ error: "sandbox_disabled" }, 503);
      const token = /^Bearer (\S{32,})$/.exec(
        c.req.header("authorization") ?? "",
      )?.[1];
      const agent =
        token &&
        cfg.data.agents[createHash("sha256").update(token).digest("hex")];
      if (!agent) return c.json({ error: "unauthorized" }, 401);
      const { customer, price } = agent;
      let subscription = agent.subscription;
      const create = c.req.path.endsWith("/checkout");
      if (create) {
        if (subscription || !agent.allowCheckout || !cfg.data.returnUrl)
          return c.json({ error: "checkout_disabled" }, 403);
        const approval = z
          .object({
            sku: z.literal(sku),
            monthlyEurCents: z.literal(plan.monthlyEurCents),
          })
          .strict();
        if (!approval.safeParse(await c.req.json().catch(() => null)).success)
          return c.json({ error: "terms_mismatch" }, 400);
      }
      if (!subscription) {
        try {
          const result = await enrollment({
            customer,
            price,
            cents: plan.monthlyEurCents,
            transport,
            key: cfg.data.key,
            create,
            returnUrl: cfg.data.returnUrl,
          });
          if (create) {
            return c.json({
              state: result.state,
              testOnly: true,
              sku,
              monthlyEurCents: plan.monthlyEurCents,
              ...(result.state === "owner_approval_required"
                ? { checkoutUrl: result.checkoutUrl }
                : {}),
            });
          }
          if (result.state !== "completed")
            return c.json(
              { error: "paid_period_required", state: result.state },
              402,
            );
          subscription = result.subscription;
        } catch {
          return c.json({ error: "checkout_unavailable" }, 503);
        }
      }
      // Read authoritative Stripe state on each request. No client-supplied entitlement.
      let response;
      try {
        const r = await transport(
          "https://api.stripe.com/v1/subscriptions/" +
            subscription +
            "?expand[]=latest_invoice",
          {
            headers: {
              Authorization: "Bearer " + cfg.data.key,
              "Stripe-Version": "2024-06-20",
            },
            signal: AbortSignal.timeout(5000),
            redirect: "error",
          },
        );
        if (!r.ok) throw new Error();
        response = paid.safeParse(await r.json());
      } catch {
        return c.json({ error: "billing_unavailable" }, 503);
      }
      const s = response.data;
      const now = Date.now() / 1000;
      if (
        !s ||
        s.id !== subscription ||
        s.customer !== customer ||
        s.items.data[0].price.id !== price ||
        s.current_period_start > now ||
        s.current_period_end <= now ||
        s.latest_invoice.customer !== customer ||
        s.latest_invoice.subscription !== subscription ||
        !s.latest_invoice.lines.data.some(
          (l) =>
            !l.proration &&
            l.price?.id === price &&
            l.period.start === s.current_period_start &&
            l.period.end === s.current_period_end,
        )
      )
        return c.json({ error: "paid_period_required" }, 402);
      const period = subscription + ":" + s.current_period_start;
      if (c.req.method === "GET") {
        const used = await db.industrialReceipt.count({ where: { period } });
        return c.json({
          ...plan,
          allowedProfiles: agent.profiles ?? Object.keys(profiles),
          used,
          remaining: plan.checks - used,
          expires: s.current_period_end,
          cancelAtPeriodEnd: s.cancel_at_period_end,
        });
      }
      const requestKey = c.req.header("Idempotency-Key") ?? "";
      const remote = c.req.path.endsWith("/enclosure");
      const parsed = (remote ? enclosureInput : input).safeParse(
        await c.req.json().catch(() => null),
      );
      if (!parsed.success || !/^[\w-]{12,100}$/.test(requestKey))
        return c.json({ error: "invalid_dimensions_or_key" }, 400);
      const payload = JSON.stringify(parsed.data);
      if (
        agent.profiles &&
        !agent.profiles.includes(parsed.data.profile ?? "industrial")
      )
        return c.json({ error: "profile_denied" }, 403);
      const data = parsed.data;
      if ("coreMm" in data && !provider)
        return c.json({ error: "providers_disabled" }, 503);
      try {
        const response = await meteredJob(
          { customer, requestKey, payload, period, limit: plan.checks },
          async () =>
            "coreMm" in data
              ? enclosureJob(data, requestKey, provider!)
              : fitReport(data, requestKey),
        );
        return c.json(response.body, response.status);
      } catch {
        return c.json({ error: "retry_same_key" }, 503);
      }
    },
  );
  return app;
}
