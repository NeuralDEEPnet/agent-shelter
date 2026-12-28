import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, randomUUID, verify } from "node:crypto";
import { db } from "../src/api/db";
import { frontDeskPublicKey, suggestResident } from "../src/api/services/front-desk";
import { env } from "../src/lib/env";

function publicKeyFrom(raw: string) {
  return createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(raw, "base64").toString("base64url") } });
}

async function resident(slug: string) {
  await db.resident.create({
    data: {
      slug, name: "Desk fixture", kind: "agent", tagline: "checks brackets", story: "offline fixture", spec: "{}",
      fingerprint: `fp-${slug}`, creatorName: "Test", creatorContact: "test@example.test", license: "MIT",
      agreementHash: `ag-${slug}`, status: "active", paidCalls: 1_000_000,
    },
  });
}

test("front desk signs its request and only returns a resident it offered", async (t) => {
  const slug = `desk-${randomUUID().slice(0, 8)}`;
  await resident(slug);
  t.after(() => db.resident.delete({ where: { slug } }));
  const before = env.SHELTER_HELPER_URL;
  t.after(() => { env.SHELTER_HELPER_URL = before; });
  const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

  env.SHELTER_HELPER_URL = undefined;
  assert.deepEqual(await suggestResident("will it print?"), { state: "offline" });

  env.SHELTER_HELPER_URL = "https://helper.example";
  assert.deepEqual(await suggestResident("x"), { state: "invalid" });
  assert.deepEqual(await suggestResident("y".repeat(501)), { state: "invalid" });

  const key = publicKeyFrom(await frontDeskPublicKey());
  let signed = false;
  const out = await suggestResident("will my bracket print?", (async (url: URL, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const message = Buffer.from(`${headers["X-Shelter-Time"]}.${init.body as string}`);
    signed = verify(null, message, key, Buffer.from(headers["X-Shelter-Signature"]!, "base64"));
    assert.equal(url.pathname, "/v1/route");
    return new Response(JSON.stringify({ resident: slug }), { status: 200 });
  }) as unknown as typeof fetch);
  assert.equal(signed, true);
  assert.equal(out.state === "match" && out.resident.slug, slug);

  assert.deepEqual(await suggestResident("anything", reply(200, { resident: "not-offered" })), { state: "none" });
  assert.deepEqual(await suggestResident("anything", reply(503, {})), { state: "busy" });
  assert.deepEqual(await suggestResident("anything", reply(401, {})), { state: "offline" });
  assert.deepEqual(await suggestResident("anything", (async () => { throw new Error("down"); }) as typeof fetch), { state: "offline" });
});
