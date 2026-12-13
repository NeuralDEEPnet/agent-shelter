import { z } from "zod";
import { createHash } from "node:crypto";
import { db } from "./db";

const sessionSchema = z.object({
  id: z.string().regex(/^cs_test_[a-zA-Z0-9]+$/),
  livemode: z.literal(false),
  mode: z.literal("subscription"),
  customer: z.string(),
  client_reference_id: z.string(),
  currency: z.literal("eur"),
  amount_total: z.number().int(),
  status: z.enum(["open", "complete", "expired"]),
  payment_status: z.string(),
  subscription: z
    .string()
    .regex(/^sub_[a-zA-Z0-9]+$/)
    .nullable(),
  url: z.string().nullable(),
});
const priceSchema = z.object({
  id: z.string(),
  active: z.literal(true),
  livemode: z.literal(false),
  currency: z.literal("eur"),
  unit_amount: z.number().int(),
  recurring: z.object({
    interval: z.literal("month"),
    interval_count: z.literal(1),
    usage_type: z.literal("licensed"),
  }),
});
type Options = {
  customer: string;
  price: string;
  cents: number;
  key: string;
  transport: typeof fetch;
  create: boolean;
  returnUrl?: string;
};

// An enrollment can only be opened by a server-provisioned checkout agent.
// Session IDs, prices and return destinations never come from the tool call.
export async function enrollment({
  customer,
  price,
  cents,
  key,
  transport,
  create,
  returnUrl,
}: Options) {
  if (!/^[sr]k_test_[a-zA-Z0-9]+$/.test(key))
    throw Error("Test credentials required");
  const id = createHash("sha256")
    .update(JSON.stringify([customer, price]))
    .digest("hex");
  const stripe = async (path: string, body?: URLSearchParams) => {
    const headers = new Headers({
      Authorization: "Bearer " + key,
      "Stripe-Version": "2024-06-20",
    });
    if (body) headers.set("Idempotency-Key", "industrial-" + id);
    const r = await transport("https://api.stripe.com/v1/" + path, {
      method: body ? "POST" : "GET",
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw Error("Stripe unavailable");
    return r.json();
  };
  const current = await db.industrialEnrollment.findUnique({ where: { id } });
  if (!current && !create) return { state: "not_started" } as const;
  let raw;
  if (current?.session) {
    raw = await stripe("checkout/sessions/" + current.session);
  } else {
    if (!create || !returnUrl) return { state: "not_started" } as const;
    const p = priceSchema.parse(await stripe("prices/" + price));
    if (p.id !== price || p.unit_amount !== cents) throw Error("Wrong price");
    const existing = z
      .object({
        has_more: z.literal(false),
        data: z.array(z.object({ status: z.string() })),
      })
      .parse(
        await stripe(
          "subscriptions?customer=" +
            customer +
            "&price=" +
            price +
            "&status=all&limit=100",
        ),
      );
    if (
      existing.data.some(
        (s) => !["canceled", "incomplete_expired"].includes(s.status),
      )
    )
      return { state: "already_subscribed" } as const;
    const hold = await db.industrialEnrollment.upsert({
      where: { id },
      create: { id, createdAt: new Date() },
      update: {},
    });
    // Stop before Stripe can expire the idempotency key on an uncertain POST.
    if (Date.now() - hold.createdAt.getTime() > 20 * 3600000)
      return { state: "review_required" } as const;
    raw = await stripe(
      "checkout/sessions",
      new URLSearchParams({
        customer,
        mode: "subscription",
        client_reference_id: id,
        success_url: returnUrl,
        "line_items[0][price]": price,
        "line_items[0][quantity]": "1",
        "payment_method_types[0]": "card",
        "subscription_data[metadata][industrial_pass]": id,
      }),
    );
  }
  const session = sessionSchema.parse(raw);
  if (
    session.customer !== customer ||
    session.client_reference_id !== id ||
    session.amount_total !== cents ||
    (current?.session && session.id !== current.session)
  )
    throw Error("Unbound checkout");
  if (!current?.session) {
    const updated = await db.industrialEnrollment.updateMany({
      where: { id, OR: [{ session: null }, { session: session.id }] },
      data: { session: session.id },
    });
    if (!updated.count) throw Error("Conflicting session");
  }
  if (
    session.status === "complete" &&
    session.payment_status === "paid" &&
    session.subscription
  )
    return { state: "completed", subscription: session.subscription } as const;
  if (session.status === "open" && create && session.url) {
    const u = new URL(session.url);
    if (
      u.origin !== "https://checkout.stripe.com" ||
      u.username ||
      u.password ||
      !u.pathname.startsWith("/c/pay/" + session.id)
    )
      throw Error("Unexpected checkout destination");
    return {
      state: "owner_approval_required",
      checkoutUrl: session.url,
    } as const;
  }
  return {
    state: session.status === "expired" ? "expired" : "pending",
  } as const;
}
