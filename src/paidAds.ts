// First-party consent gate. Never load third-party code on checkout return URLs.
const pixelId = 'JkqsuKRwrUDLEztZahUvHw';
const preference = 'ndn:ads:v1';
const pending = 'ndn:paid:v1';
type Payment = { id: string; amount: number; currency: string; plan?: string };
type Queue = ((...args: unknown[]) => void) & { q: unknown[][] };
const host = window as Window & { oaiq?: Queue };

function safePage() {
  const url = new URL(location.href);
  return ['/', '/r/sketchpilot-neural-deep-design-director', '/me', '/pricing'].includes(url.pathname)
    && !url.hash && [...url.searchParams.keys()].every(k => /^(utm_(source|medium|campaign|content|term)|oppref|olref)$/.test(k))
    && !/[?&](token|session_id|code)=/i.test(document.referrer);
}

function flush() {
  if (window.top !== window || !safePage() || localStorage.getItem(preference) !== 'yes') return;
  if (!host.oaiq) {
    const queue: Queue = Object.assign((...args: unknown[]) => { queue.q.push(args); }, {q: [] as unknown[][]});
    host.oaiq = queue;
    const script = document.createElement('script');
    script.src = 'https://bzrcdn.openai.com/sdk/oaiq.min.js';
    script.async = true;
    document.head.appendChild(script);
    queue('init', {pixelId});
    queue('consent', true);
  }
  const raw = sessionStorage.getItem(pending);
  if (!raw) return;
  const p: Payment = JSON.parse(raw);
  const payload = p.plan ? {type:'plan_enrollment', plan_id:p.plan} : {type:'contents'};
  host.oaiq('measure', p.plan ? 'subscription_created' : 'order_created',
    {...payload, amount:p.amount, currency:p.currency}, {event_id:p.id});
  sessionStorage.removeItem(pending);
}

export async function paid(p?: Payment) {
  try {
    if (window.top !== window || !p || !p.id || !Number.isSafeInteger(p.amount) || p.amount <= 0 ||
        !/^[A-Z]{3}$/.test(p.currency) || localStorage.getItem(preference) !== 'yes') return;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pixelId + p.id));
    const id = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
    if (localStorage.getItem(preference) !== 'yes' || sessionStorage.getItem('sent:'+id)) return;
    sessionStorage.setItem(pending, JSON.stringify({...p,id}));
    sessionStorage.setItem('sent:'+id,'1');
    flush();
  } catch { /* Storage restrictions must never block checkout. */ }
}

function setup() {
  if (!safePage() || window.top !== window) return;
  const params = new URLSearchParams(location.search);
  const saved = localStorage.getItem(preference);
  if (!saved && params.get('utm_source') !== 'chatgpt' && !params.has('oppref')) return;
  const panel = document.createElement('aside');
  panel.style.cssText = 'position:fixed;bottom:12px;left:12px;max-width:min(360px,90vw);padding:10px;background:#17202b;color:white;z-index:9999;border-radius:10px;font:14px/1.45 system-ui';
  const button = (label:string, action:()=>void) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:6px;color:white;text-decoration:underline;cursor:pointer';
    b.onclick = action;
    panel.append(b);
  };
  function choose(yes:boolean) {
    localStorage.setItem(preference, yes ? 'yes' : 'no');
    if (!yes) {
      sessionStorage.removeItem(pending);
      host.oaiq?.('consent', false);
      if (host.oaiq) location.reload();
    } else flush();
    compact();
  }
  function explain() {
    panel.textContent = 'Allow OpenAI ad measurement? This uses cookies and shares visits, purchase details and matched identifiers such as hashed email with OpenAI. Optional. Change this here anytime. ';
    button('Allow',()=>choose(true));
    button('Decline',()=>choose(false));
  }
  function compact() {
    panel.replaceChildren();
    button('Ad privacy', explain);
  }
  document.body.append(panel);
  if (saved) compact(); else explain();
  flush();
}
try {
  setup();
  window.addEventListener('pageshow', () => {
    try { flush(); } catch { /* Leave measurement pending when storage is unavailable. */ }
  });
} catch {
  // Optional measurement must never prevent the application from starting.
}
