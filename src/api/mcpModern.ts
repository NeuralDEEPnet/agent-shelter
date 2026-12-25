/**
 * MCP 2026-07-28 ("modern") support for the shelter's Streamable HTTP endpoints.
 *
 * Modern requests carry their protocol version, client info and capabilities in `params._meta`
 * (`io.modelcontextprotocol/protocolVersion`, …) and mirror routing fields into the
 * `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers. There is no `initialize` handshake:
 * every request stands alone, which the shelter's endpoints already did.
 *
 * Legacy clients (2025-11-25 and earlier) are unchanged: a request without the modern `_meta`
 * version key goes to the existing handlers exactly as before. That makes the endpoints dual-era.
 *
 * Spec: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http
 */

export const MODERN_MCP_PROTOCOLS = ["2026-07-28"] as const;

export const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
export const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

/** JSON-RPC error codes the 2026-07-28 revision defines. */
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;
export const HEADER_MISMATCH = -32020;

/** Methods whose `Mcp-Name` header mirrors `params.name` or `params.uri`. */
const NAMED_METHODS: Record<string, "name" | "uri"> = {
  "tools/call": "name",
  "prompts/get": "name",
  "resources/read": "uri",
};

/** List results a client may cache for a short while. Catalog text changes as residents arrive. */
const CACHEABLE_LISTS = new Set(["tools/list", "resources/list", "resources/templates/list", "prompts/list"]);
const LIST_TTL_MS = 60_000;
const DISCOVER_TTL_MS = 300_000;

export type JsonRpcMessage = {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
};

export type HandlerOut = Record<string, unknown> | null;
export type Handler = (message: JsonRpcMessage) => Promise<HandlerOut>;
export type HeaderLookup = (name: string) => string | undefined | null;

export type ModernReply = { status: number; body: Record<string, unknown> | null; protocolVersion: string };

/** The `_meta` object of a request, or null when it has none. */
function metaOf(message: JsonRpcMessage): Record<string, unknown> | null {
  const meta = message.params?._meta;
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : null;
}

/** A request is modern when its `_meta` names a protocol version. Everything else is served as legacy. */
export function isModernRequest(message: JsonRpcMessage): boolean {
  const meta = metaOf(message);
  return meta !== null && META_PROTOCOL_VERSION in meta;
}

/** Decode the `=?base64?…?=` sentinel the spec allows for `Mcp-Name` values that are not plain ASCII. */
export function decodeHeaderValue(value: string): string | null {
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(value);
  if (!m) return value;
  try {
    return Buffer.from(m[1], "base64").toString("utf8");
  } catch {
    return null;
  }
}

/** Header characters RFC 9110 allows in a field value: visible ASCII, space and tab. */
const SAFE_HEADER_VALUE = /^[\x20-\x7e\t]*$/;

/** All versions the endpoint serves, newest first: the modern revision, then the legacy ones. */
export function supportedVersions(legacy: readonly string[]): string[] {
  return [...MODERN_MCP_PROTOCOLS, ...legacy];
}

function errorBody(id: JsonRpcMessage["id"], code: number, message: string, data?: Record<string, unknown>) {
  return { jsonrpc: "2.0", id: id ?? null, error: data ? { code, message, data } : { code, message } };
}

/**
 * Check a modern request against the version it asks for and the headers it must carry.
 * Returns a ready 400 reply when it fails, otherwise null.
 */
export function validateModern(message: JsonRpcMessage, header: HeaderLookup, legacy: readonly string[]): ModernReply | null {
  const meta = metaOf(message) ?? {};
  const requested = meta[META_PROTOCOL_VERSION];
  const fallback = MODERN_MCP_PROTOCOLS[0];
  if (typeof requested !== "string" || !(MODERN_MCP_PROTOCOLS as readonly string[]).includes(requested)) {
    return {
      status: 400,
      protocolVersion: fallback,
      body: errorBody(message.id, UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {
        supported: supportedVersions(legacy),
        requested: typeof requested === "string" ? requested : null,
      }),
    };
  }
  const mismatch = (detail: string): ModernReply => ({
    status: 400,
    protocolVersion: requested,
    body: errorBody(message.id, HEADER_MISMATCH, `Header mismatch: ${detail}`),
  });
  const versionHeader = header("mcp-protocol-version");
  if (!versionHeader) return mismatch("MCP-Protocol-Version header is missing");
  if (versionHeader !== requested) return mismatch(`MCP-Protocol-Version header value '${versionHeader}' does not match body value '${requested}'`);
  const methodHeader = header("mcp-method");
  if (!methodHeader) return mismatch("Mcp-Method header is missing");
  if (methodHeader !== message.method) return mismatch(`Mcp-Method header value '${methodHeader}' does not match body value '${message.method}'`);
  const field = NAMED_METHODS[message.method];
  if (field) {
    const raw = header("mcp-name");
    if (!raw) return mismatch("Mcp-Name header is missing");
    if (!SAFE_HEADER_VALUE.test(raw)) return mismatch("Mcp-Name header contains invalid characters");
    const decoded = decodeHeaderValue(raw);
    const bodyValue = message.params?.[field];
    if (decoded === null || typeof bodyValue !== "string" || decoded !== bodyValue) {
      return mismatch(`Mcp-Name header value does not match body ${field}`);
    }
  }
  return null;
}

/**
 * Serve one modern request through an existing legacy handler.
 *
 * `server/discover` is answered from the handler's own `initialize` result, so the capabilities,
 * server identity and instructions stay defined in one place. Other methods go to the handler
 * unchanged, with `_meta` removed from their params; list results get cache hints, and an unknown
 * method answers 404 as the transport requires.
 */
export async function serveModern(
  message: JsonRpcMessage,
  header: HeaderLookup,
  handler: Handler,
  legacy: readonly string[],
): Promise<ModernReply> {
  const invalid = validateModern(message, header, legacy);
  if (invalid) return invalid;
  const version = String(metaOf(message)?.[META_PROTOCOL_VERSION]);

  // A modern client never sends initialize; it belongs to the legacy handshake.
  if (message.method === "initialize") {
    return { status: 400, protocolVersion: version, body: errorBody(message.id, -32601, "initialize is not part of MCP 2026-07-28; send requests with _meta instead") };
  }

  if (message.method === "server/discover") {
    const init = await handler({ jsonrpc: "2.0", id: message.id ?? null, method: "initialize", params: { protocolVersion: legacy[0] ?? "2025-11-25" } });
    const result = (init?.result ?? {}) as { capabilities?: unknown; serverInfo?: unknown; instructions?: unknown };
    return {
      status: 200,
      protocolVersion: version,
      body: {
        jsonrpc: "2.0",
        id: message.id ?? null,
        result: {
          resultType: "complete",
          supportedVersions: supportedVersions(legacy),
          capabilities: result.capabilities ?? {},
          ...(result.serverInfo ? { _meta: { [META_SERVER_INFO]: result.serverInfo } } : {}),
          ...(typeof result.instructions === "string" ? { instructions: result.instructions } : {}),
          ttlMs: DISCOVER_TTL_MS,
          cacheScope: "public",
        },
      },
    };
  }

  const params = { ...(message.params ?? {}) };
  delete params._meta;
  const out = await handler({ ...message, params });
  if (!out) return { status: 202, protocolVersion: version, body: null };

  const error = out.error as { code?: number } | undefined;
  if (error?.code === -32601) return { status: 404, protocolVersion: version, body: out };
  if (error) return { status: 200, protocolVersion: version, body: out };

  const result = out.result;
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const extra: Record<string, unknown> = { resultType: "complete" };
    // Cache hints only for lists. Scope is private: a caller's quota and wallet notices can differ.
    if (CACHEABLE_LISTS.has(message.method)) Object.assign(extra, { ttlMs: LIST_TTL_MS, cacheScope: "private" });
    return { status: 200, protocolVersion: version, body: { ...out, result: { ...(result as Record<string, unknown>), ...extra } } };
  }
  return { status: 200, protocolVersion: version, body: out };
}
