// Advertising measurement is optional and isolated from application/payment logic.
const pixelId = "JkqsuKRwrUDLEztZahUvHw";
const preference = "ndn:ads:v1";
const clickKey = "ndn:ads:click:v1";
const pending = "ndn:paid:v2";
const lifetime = 30 * 24 * 60 * 60 * 1000;
type Payment = { id: string; amount: number; currency: string; plan?: string };
type Queue = ((...args: unknown[]) => void) & { q: unknown[][] };
const host = window as Window & { oaiq?: Queue };
let initialized = false;
let viewed = false;
// Held strictly in memory until explicit Allow so SPA navigation before consent
// does not lose oppref, while writing zero storage and sending zero requests pre-consent.
let landedOppref: string | undefined;

function safePage() {
  const url = new URL(location.href);
  return (["/", "/me", "/market", "/bounties"].includes(url.pathname) || /^\/r\/[a-z0-9-]+$/i.test(url.pathname))
    && !url.hash && [...url.searchParams.keys()].every(k => /^(utm_(source|medium|campaign|content|term|id)|account_id|campaign_id|ad_group_id|ad_id|ad_account_id|oppref|olref)$/.test(k))
    && !/[?&](token|session_id|code|state)=/i.test(document.referrer);
}

function rememberLandedOppref() {
  try {
    if (window.top !== window || !safePage()) return;
    if (localStorage.getItem(preference) === "no") return;
    const ref = new URL(location.href).searchParams.get("oppref");
    if (ref && ref.length > 0 && ref.length <= 2048) landedOppref = ref;
  } catch { /* ignore */ }
}

export function measurementContext(): { consent: true; oppref?: string } | undefined {
  try {
    if (window.top !== window || localStorage.getItem(preference) !== "yes") return;
    if (safePage()) {
      const ref = new URL(location.href).searchParams.get("oppref");
      if (ref && ref.length > 0 && ref.length <= 2048) {
        landedOppref = ref;
        localStorage.setItem(clickKey, JSON.stringify({ ref, at: Date.now() }));
      }
    }
    if (landedOppref && !localStorage.getItem(clickKey)) {
      localStorage.setItem(clickKey, JSON.stringify({ ref: landedOppref, at: Date.now() }));
    }
    const raw = localStorage.getItem(clickKey);
    const click = raw ? JSON.parse(raw) as { ref: string; at: number } : undefined;
    if (click && typeof click.ref === "string" && click.ref.length <= 2048 &&
      Number.isFinite(click.at) && Date.now() >= click.at && Date.now() - click.at <= lifetime) {
      return { consent: true, oppref: click.ref };
    }
    localStorage.removeItem(clickKey);
    return { consent: true };
  } catch { return; }
}

function flush() {
  if (!safePage() || !measurementContext()) return;
  if (!host.oaiq) {
    const queue: Queue = Object.assign((...args: unknown[]) => { queue.q.push(args); }, { q: [] as unknown[][] });
    host.oaiq = queue;
    const script = document.createElement("script");
    script.src = "https://bzrcdn.openai.com/sdk/oaiq.min.js";
    script.async = true;
    document.head.appendChild(script);
  }
  if (!initialized) {
    host.oaiq("consent", true);
    host.oaiq("init", { pixelId });
    initialized = true;
  }
  if (!viewed) {
    host.oaiq("measure", "page_viewed", { type: "contents" }, { opt_out: true });
    viewed = true;
  }
  const raw = sessionStorage.getItem(pending);
  if (!raw) return;
  const items = JSON.parse(raw) as Payment[];
  for (const p of items) {
    if (sessionStorage.getItem("ndn:sent:" + p.id)) continue;
    host.oaiq("measure", p.plan ? "subscription_created" : "order_created",
      { ...(p.plan ? { type: "plan_enrollment", plan_id: p.plan } : { type: "contents" }),
        amount: p.amount, currency: p.currency }, { event_id: p.id, opt_out: true });
    sessionStorage.setItem("ndn:sent:" + p.id, "1");
  }
  sessionStorage.removeItem(pending);
}

// Only called with the server-verified payment record.
export async function paid(p?: Payment) {
  try {
    if (!measurementContext() || !p || !p.id || !Number.isSafeInteger(p.amount) || p.amount <= 0 ||
       !/^[A-Z]{3}$/.test(p.currency)) return;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pixelId + p.id));
    const id = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    if (!measurementContext() || sessionStorage.getItem("ndn:sent:" + id)) return;
    const raw = sessionStorage.getItem(pending);
    const items = raw ? JSON.parse(raw) as Payment[] : [];
    if (!items.some(item => item.id === id)) sessionStorage.setItem(pending, JSON.stringify([...items, { ...p, id }]));
    flush();
  } catch { /* Measurement must not interrupt a purchase. */ }
}

function setup() {
  rememberLandedOppref();
  if (!safePage() || window.top !== window) return;
  const saved = localStorage.getItem(preference);
  const panel = document.createElement("aside");
  panel.setAttribute("aria-label", "Advertising measurement preferences");
  panel.style.cssText = "position:fixed;bottom:12px;left:12px;max-width:min(360px,90vw);padding:10px;background:#17202b;color:white;z-index:9999;border-radius:10px;font:14px/1.45 system-ui";
  const button = (label: string, action: () => void) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText = "padding:6px;color:white;text-decoration:underline;cursor:pointer";
    b.onclick = action;
    panel.append(b);
  };
  function choose(yes: boolean) {
    try {
      localStorage.setItem(preference, yes ? "yes" : "no");
      if (!yes) {
        landedOppref = undefined;
        localStorage.removeItem(clickKey);
        sessionStorage.removeItem(pending);
        host.oaiq?.("consent", false);
        try {
          void import("./lib/client")
            .then(({ client }) => (client as unknown as { revokeAdsMeasurement?: () => Promise<unknown> }).revokeAdsMeasurement?.())
            .catch(() => {});
        } catch { /* ignore in isolated test runtimes */ }
        if (initialized) location.reload();
      } else flush();
    } catch { /* Stay available when storage is disabled. */ }
    compact();
  }
  function explain() {
    panel.textContent = "Allow optional OpenAI ad measurement of visits and confirmed payments? Cookies and supported matched identifiers may be used for attribution. Change your choice here anytime. ";
    button("Allow", () => choose(true));
    button("Decline", () => choose(false));
  }
  function compact() {
    panel.replaceChildren();
    button("Ad privacy", explain);
  }
  document.body.append(panel);
  if (saved) compact(); else explain();
  flush();
}

try {
  setup();
  window.addEventListener("pageshow", () => { try { flush(); } catch { /* Optional reporting. */ } });
  window.addEventListener("popstate", () => { try { flush(); } catch { /* Optional reporting. */ } });
  // SPA checkout returns may remove a capability token after the payment verifies.
  // Never load the SDK on that URL. Try only while a confirmed payment is queued.
  window.setInterval(() => {
    try { if (sessionStorage.getItem(pending)) flush(); } catch { /* Optional reporting. */ }
  }, 1000);
} catch { /* Optional reporting must not prevent startup. */ }
