// Reads an MCP client config and names the package behind each server. Runs only in the browser.
// Nothing but a package name ever leaves this file: no env values, headers, URLs or other arguments.
export function stripVersion(registry, spec) {
  if (registry === "npm") return spec.replace(/^(@[^/@]+\/[^@]+|[^@]+)@.*$/, "$1");
  return spec.replace(/\[.*?\]/, "").replace(/(===?|~=|>=|<=|!=|>|<|@).*$/, "").trim();
}
const NPM = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const PYPI = /^[a-z0-9][\w.-]*$/i;
const base = (cmd) => String(cmd).split(/[\\/]/).pop().toLowerCase().replace(/\.(cmd|exe|ps1)$/, "");

function fromRunner(registry, args, sourceFlags, valueFlags) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const [flag, inline] = a.split(/=(.*)/s);
    if (sourceFlags.includes(flag)) return pick(registry, inline ?? args[i + 1]);
    if (valueFlags.includes(a)) { i++; continue; }
    if (a.startsWith("-")) continue;
    return pick(registry, a);
  }
  return { why: "no package named in its arguments" };
}
function pick(registry, spec) {
  const name = stripVersion(registry, String(spec ?? ""));
  if (/^(git\+|https?:|github:|file:|\.|\/|~)/.test(String(spec)) || !(registry === "npm" ? NPM : PYPI).test(name)) return { why: "runs from a repository or a local path" };
  return { registry, name };
}
export function identify(entry) {
  if (!entry || typeof entry !== "object") return { why: "not a server entry" };
  if (entry.url || entry.serverUrl || entry.httpUrl) return { why: "remote server: no package to check" };
  let cmd = entry.command;
  let args = (Array.isArray(entry.args) ? entry.args : []).map(String);
  if (cmd && typeof cmd === "object") { args = (cmd.args ?? []).map(String); cmd = cmd.path ?? cmd.command; }
  if (Array.isArray(cmd)) { args = cmd.slice(1).map(String); cmd = cmd[0]; }
  if (typeof cmd !== "string") return { why: "no command" };
  if (!args.length && /\s/.test(cmd.trim()) && /^(npx|bunx|uvx|pnpm|yarn|docker|pipx|uv)\s/.test(cmd.trim())) { const p = cmd.trim().split(/\s+/); cmd = p[0]; args = p.slice(1); }
  let run = base(cmd);
  if (run === "cmd" && /^\/c$/i.test(args[0] ?? "")) { run = base(args[1] ?? ""); args = args.slice(2); }
  if (run === "npx" || run === "bunx") return fromRunner("npm", args, ["-p", "--package"], ["-c", "--call"]);
  if ((run === "pnpm" || run === "yarn") && args[0] === "dlx") return fromRunner("npm", args.slice(1), ["--package"], []);
  if (run === "npm" && (args[0] === "exec" || args[0] === "x")) return fromRunner("npm", args.slice(1), ["-p", "--package"], []);
  if (run === "bun" && args[0] === "x") return fromRunner("npm", args.slice(1), [], []);
  const uvFlags = ["--with", "--python", "-p", "--index-url", "--extra-index-url", "--index", "--directory"];
  if (run === "uvx") return fromRunner("pypi", args, ["--from"], uvFlags);
  if (run === "uv" && args[0] === "tool" && args[1] === "run") return fromRunner("pypi", args.slice(2), ["--from"], uvFlags);
  if (run === "pipx" && args[0] === "run") return fromRunner("pypi", args.slice(1), ["--spec"], ["--python"]);
  if (run === "docker" || run === "podman") {
    const image = args.map((a) => a.replace(/^docker\.io\//, "").replace(/(:[\w.-]+)?(@sha256:\w+)?$/, "")).find((a) => /^mcp\/[\w.-]+$/.test(a));
    return image ? { registry: "docker", name: image } : { why: "container image: only Docker's mcp/ images are covered" };
  }
  return { why: "runs a local program" };
}
function dropComments(text) {
  let out = "", str = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (str) { out += c; if (c === "\\") out += text[++i] ?? ""; else if (c === '"') str = false; continue; }
    if (c === '"') { str = true; out += c; }
    else if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; out += "\n"; }
    else if (c === "/" && text[i + 1] === "*") { i = text.indexOf("*/", i + 2); if (i < 0) break; i++; }
    else out += c;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}
/** A config (JSON, comments allowed), or package names one per line. */
export function readInput(text) {
  const t = text.trim();
  if (!t) return { servers: [] };
  if (/^[{["]/.test(t)) {
    let json;
    try { json = JSON.parse(dropComments(t)); } catch {
      try { json = JSON.parse(dropComments(`{${t.replace(/,\s*$/, "")}}`)); } catch { return { error: "This isn't valid JSON. Check for a missing comma or bracket." }; }
    }
    const map = json.mcpServers ?? json.servers ?? json.context_servers ?? json.mcp?.servers ?? json.mcp ?? json;
    const servers = Object.entries(map).filter(([, v]) => v && typeof v === "object" && !Array.isArray(v)).map(([label, v]) => ({ label, ...identify(v) }));
    return servers.length ? { servers } : { error: "No servers found. Paste the whole file, or the part under “mcpServers”." };
  }
  const servers = t.split(/[\n,]+/).map((l) => l.trim()).filter(Boolean).slice(0, 60).map((l) => {
    const py = /^(pypi:|uvx\s|pip install\s)/i.test(l);
    const raw = l.replace(/^(npm:|pypi:|npx\s+(-y\s+|--yes\s+)?|uvx\s+|pip install\s+)/i, "").split(/\s/)[0];
    const id = /^mcp\//.test(raw) ? { registry: "docker", name: raw.replace(/:.*$/, "") } : pick(py ? "pypi" : "npm", raw);
    return { label: raw, guessed: !py && !/^(npm:|npx)/i.test(l) && !raw.startsWith("@"), ...id };
  });
  return { servers };
}
