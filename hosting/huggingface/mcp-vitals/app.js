import { readInput } from "./parse.js";
const API = "https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/shelter/check";
const $ = (id) => document.getElementById(id);
const n = (x) => x.toLocaleString("en-US");
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null)); return e; };
const link = (href, text) => (/^https:\/\//.test(href ?? "") ? el("a", { href, textContent: text, target: "_blank", rel: "noopener" }) : text);
const data = await (await fetch("data.json")).json();
const known = new Map(data.servers.flatMap((s) => s.packages.map((p) => [`${p.registry}:${p.name}`, { ...s, pkg: p }])));

const BEATS = {
  live: "M0 20H22l4-5 4 5h5l3 4 5-20 6 27 4-11h12l4-5 4 5h23",
  stale: "M0 20H36l4-3 4 3h4l3-9 4 13 3-4H96",
  dead: "M0 20H96", missing: "M0 20H30M42 20h12M66 20H96", unknown: "M0 20H96",
};
const TITLES = { live: "Alive", stale: "Fading", dead: "Dead", missing: "Doesn't exist", unknown: "Not checked" };

function fromKnown(k) {
  return { state: k.status === "archived" ? "dead" : "stale", text: k.summary, evidence: k.evidence, replacements: k.replacements };
}
async function lookUp(s) {
  if (!s.name) return { state: "unknown", text: s.why };
  const k = known.get(`${s.registry}:${s.name}`) ?? (s.guessed ? known.get(`pypi:${s.name}`) : null);
  if (k) return fromKnown(k);
  if (s.registry === "docker") return { state: "unknown", text: "This image isn't on our list yet." };
  let r = await ask(s.registry, s.name);
  if (r?.verdict === "not-found" && s.guessed) { const p = await ask("pypi", s.name); if (p && p.verdict !== "not-found") r = p; }
  if (!r) return { state: "unknown", text: "The lookup didn't answer. Try again in a minute." };
  const age = r.daysSinceRelease == null ? "" : `Last release ${n(r.daysSinceRelease)} days ago. `;
  const reps = (r.replacements ?? []).map((x) => ({ name: x.name, kind: x.kind, how: x.how, url: x.evidence?.[0] ?? null }));
  if (!reps.length && r.successor?.name) reps.push({ name: r.successor.label ?? r.successor.name, kind: "declared", how: r.successor.note, url: r.successor.url });
  if (r.verdict === "not-found") return { state: "missing", text: `${s.registry === "npm" ? "npm" : "PyPI"} has no public package with this name. If it isn't private to you, remove it: whoever registers the name could run code on your machine.` };
  if (r.verdict === "gone") return { state: "dead", text: "Unpublished: its registry no longer serves it.", replacements: reps };
  if (r.deprecated || r.repositoryArchived || ["abandoned", "moved"].includes(r.verdict)) return { state: "dead", text: r.deprecated ? `Its maintainers say: “${String(r.deprecated).slice(0, 220)}”` : `${age}Its repository is archived.`, replacements: reps, url: r.registryUrl };
  if (["stale", "sheltered"].includes(r.verdict)) return { state: "stale", text: `${age}Not officially abandoned, but nobody has released a fix in a long time.`, replacements: reps, url: r.registryUrl };
  if (r.verdict === "maintained") return { state: "live", text: `${age}Not deprecated.`, url: r.registryUrl };
  return { state: "unknown", text: r.headline ?? "Not enough public information to say.", url: r.registryUrl };
}
async function ask(registry, name) {
  try {
    const res = await fetch(`${API}?registry=${registry}&name=${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(20000) });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}
const KIND = { official: "official, run by the vendor", declared: "named by its maintainers", fork: "maintained fork", alternative: "a different project that does the same job" };
function row(s, v) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 96 34"); svg.setAttribute("class", "beat"); svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path"); path.setAttribute("d", BEATS[v.state]); svg.append(path);
  const body = el("div", {}, el("div", { className: "name", textContent: s.name ?? s.label }), el("div", { className: "state", textContent: TITLES[v.state] }),
    el("p", {}, v.text, v.evidence || v.url ? " " : null, v.evidence || v.url ? link(v.evidence ?? v.url, "Source") : null));
  for (const r of (v.replacements ?? []).slice(0, 2)) {
    body.append(el("div", { className: "instead" }, el("p", {}, "Use ", el("strong", {}, link(r.url, r.name)), KIND[r.kind] ? ` (${KIND[r.kind]})` : ""), r.how ? el("p", { className: "how", textContent: r.how }) : null));
  }
  return el("div", { className: `row ${v.state}` }, svg, body);
}
$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const out = $("results"); const btn = e.submitter ?? $("form").querySelector("button");
  const { servers, error } = readInput($("input").value);
  out.hidden = false;
  if (error || !servers.length) { out.replaceChildren(el("p", { textContent: error ?? "Paste a config or a package name first." })); return; }
  btn.disabled = true;
  out.replaceChildren(el("p", { textContent: `Checking ${servers.length} ${servers.length === 1 ? "server" : "servers"}…` }));
  const verdicts = new Array(servers.length); let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (next < servers.length) { const i = next++; verdicts[i] = await lookUp(servers[i]); } }));
  const count = (...st) => verdicts.filter((v) => st.includes(v.state)).length;
  const bad = count("dead", "missing"), weak = count("stale"), checked = servers.length - count("unknown");
  const head = !checked ? "Nothing here could be checked" : bad ? `${bad} of ${checked} ${bad === 1 ? "is" : "are"} dead` : weak ? `None dead, ${weak} fading` : checked === 1 ? "It's alive" : `All ${checked} are alive`;
  const order = { missing: 0, dead: 1, stale: 2, live: 3, unknown: 4 };
  const rows = servers.map((s, i) => [s, verdicts[i]]).sort((a, b) => order[a[1].state] - order[b[1].state]).map(([s, v]) => row(s, v));
  out.replaceChildren(el("h2", { textContent: head }), ...rows);
  btn.disabled = false;
  out.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" });
});
$("example").addEventListener("click", () => {
  $("input").value = JSON.stringify({ mcpServers: {
    github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: "stays-in-your-browser" } },
    postgres: { command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres", "postgresql://localhost/app"] },
    playwright: { command: "npx", args: ["@playwright/mcp@latest"] },
    sqlite: { command: "uvx", args: ["mcp-server-sqlite", "--db-path", "app.db"] } } }, null, 2);
  $("form").requestSubmit();
});

const dead = data.servers.filter((s) => s.status === "archived");
const counted = dead.flatMap((s) => s.packages.filter((p) => p.weekly != null).map((p) => ({ ...p, s }))).sort((a, b) => b.weekly - a.weekly);
const total = counted.reduce((a, p) => a + p.weekly, 0);
$("lede").textContent = `MCP packages that their own maintainers have archived were downloaded ${(total / 1e6).toFixed(2)} million times in one week. They get no security fixes, and many hold your access tokens.`;
const spike = counted.find((p) => p.name === data.census?.spike?.package);
if (spike && spike.weekly > total * 0.25) $("lede").after(el("p", { className: "fine", textContent: `${n(spike.weekly)} of those are one package, ${spike.name}, ${data.census.spike.text}. Without it the week is still ${n(total - spike.weekly)}.` }));
$("tablenote").textContent = `Counted ${data.period}. A download isn't a person: automated builds count too, so read these as how often the package is still being installed.`;
$("table").querySelector("tbody").append(...counted.slice(0, 12).map((p) => el("tr", {}, el("td", { className: "name", textContent: p.name }), el("td", { className: "num", textContent: n(p.weekly) }), el("td", {}, p.s.replacements[0] ? link(p.s.replacements[0].url, p.s.replacements[0].name) : "No replacement found"))));
$("method").textContent = `“Dead” means deprecated, unpublished or archived by its own maintainers. “Fading” means no release in over a year, or a repository gone quiet. This says nothing about code quality. Replacements were checked against the vendor's own pages on ${data.checkedAt}.`;
if (data.census) {
  const c = data.census;
  $("census").hidden = false;
  $("census").append(el("h2", { textContent: c.title }), el("p", { textContent: c.intro }), el("ul", { className: "facts" }, ...c.facts.map((f) => el("li", {}, el("b", { textContent: f.value }), el("span", { textContent: f.text })))), el("p", { className: "fine", textContent: c.method }));
}
