// Bare v3 server for Cloudflare Workers.
// Spec: https://github.com/tomphttp/specifications
// The client is @mercuryworkshop/bare-transport, which talks Bare v3 over plain HTTP.

const REQUEST_HEADER_BLOCKLIST = new Set([
  "accept-encoding",
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-visitor",
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "x-bare-forward-headers",
  "x-bare-headers",
  "x-bare-pass-headers",
  "x-bare-pass-status",
  "x-bare-url",
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-real-ip",
]);

// Workers decompresses upstream bodies, so encoding and length headers would be lies.
// content-range survives because range responses still need it.
const RESPONSE_HEADER_BLOCKLIST = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);
const MAX_BARE_HEADER_BYTES = 128 * 1024;
const SPLIT_AT = 3_000;

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".localdomain"];

export class BareError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly id = "",
  ) {
    super(message);
    this.name = "BareError";
  }
}

export function corsHeaders(request: Request): Headers {
  const headers = new Headers();
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-allow-methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
  headers.set(
    "access-control-allow-headers",
    request.headers.get("access-control-request-headers") ??
      "content-type, range, x-bare-url, x-bare-headers, x-bare-forward-headers, x-bare-pass-headers, x-bare-pass-status",
  );
  headers.set("access-control-expose-headers", "*");
  headers.set("access-control-max-age", "86400");
  headers.set("vary", "Access-Control-Request-Headers");
  return headers;
}

export function bareInfo() {
  return {
    versions: ["v3"],
    language: "ServiceWorker",
    project: {
      name: "Jax Proxy",
      description: "Bare v3 tunnel for the Jax browser shell",
      version: "1.0.0",
    },
  };
}

export function errorResponse(error: BareError, request: Request): Response {
  const headers = corsHeaders(request);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(
    JSON.stringify({ code: error.code, id: error.id || undefined, message: error.message }),
    { status: error.status, headers },
  );
}

function jsonError(status: number, code: string, message: string, request: Request): Response {
  return errorResponse(new BareError(status, code, message, "request"), request);
}

function normalizeHostname(hostname: string): string {
  return hostname.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
}

function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  if (octets.some((octet) => Number.isNaN(octet) || octet > 255)) return null;
  return octets;
}

function ipv4IsBlocked([a = 0, b = 0]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function hostIsBlocked(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (!host) return true;
  if (host === "localhost" || host === "::" || host === "::1" || host === "0.0.0.0") return true;
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;

  const v4 = parseIpv4(host);
  if (v4 && ipv4IsBlocked(v4)) return true;

  if (host.includes(":")) {
    if (host.startsWith("::ffff:")) {
      const mapped = parseIpv4(host.slice(7));
      if (mapped && ipv4IsBlocked(mapped)) return true;
    }
    if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  }
  return false;
}

function parseRemote(raw: string | null, protocols: readonly string[] = ["http:", "https:"]): URL {
  if (!raw) throw new BareError(400, "MISSING_BARE_HEADER", "Header was not specified.", "request.headers.x-bare-url");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BareError(400, "INVALID_BARE_HEADER", "x-bare-url is not a valid URL.", "request.headers.x-bare-url");
  }
  if (!protocols.includes(url.protocol)) {
    throw new BareError(
      400,
      "INVALID_BARE_HEADER",
      `Only ${protocols.join(", ")} are allowed.`,
      "request.headers.x-bare-url",
    );
  }
  if (url.username || url.password) {
    throw new BareError(400, "FORBIDDEN_BARE_HEADER", "Credentials in the URL are not allowed.", "request.headers.x-bare-url");
  }
  if (hostIsBlocked(url.hostname)) {
    throw new BareError(403, "FORBIDDEN_REMOTE", "That host is not reachable through this proxy.", "request.headers.x-bare-url");
  }
  return url;
}

// The client splits large x-bare-headers values into x-bare-headers-0, -1, ...
function joinedBareHeaders(headers: Headers): Headers {
  const clone = new Headers(headers);
  if (clone.get("x-bare-headers") !== null) return clone;
  const parts: { id: number; value: string }[] = [];
  let total = 0;
  for (const [name, value] of headers) {
    if (!name.startsWith("x-bare-headers-")) continue;
    const id = Number(name.slice("x-bare-headers-".length));
    if (!Number.isInteger(id) || id < 0) continue;
    if (!value.startsWith(";")) {
      throw new BareError(400, "INVALID_BARE_HEADER", "Split header did not start with a semicolon.", `request.headers.${name}`);
    }
    total += value.length;
    if (total > MAX_BARE_HEADER_BYTES) {
      throw new BareError(431, "HEADER_TOO_LARGE", "Bare headers are too large.", "request.headers.x-bare-headers");
    }
    parts.push({ id, value: value.slice(1) });
  }
  if (parts.length === 0) return clone;
  parts.sort((a, b) => a.id - b.id);
  clone.set("x-bare-headers", parts.map((part) => part.value).join(""));
  return clone;
}

function parseRemoteHeaders(raw: string | null): Headers {
  if (raw === null) {
    throw new BareError(400, "MISSING_BARE_HEADER", "Header was not specified.", "request.headers.x-bare-headers");
  }
  if (raw.length > MAX_BARE_HEADER_BYTES) {
    throw new BareError(431, "HEADER_TOO_LARGE", "Bare headers are too large.", "request.headers.x-bare-headers");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BareError(400, "INVALID_BARE_HEADER", "x-bare-headers contained invalid JSON.", "request.headers.x-bare-headers");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BareError(400, "INVALID_BARE_HEADER", "x-bare-headers must be a JSON object.", "request.headers.x-bare-headers");
  }

  const headers = new Headers();
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    const lower = name.toLowerCase();
    if (REQUEST_HEADER_BLOCKLIST.has(lower)) continue;
    if (typeof value === "string") {
      headers.append(name, value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item !== "string") {
          throw new BareError(400, "INVALID_BARE_HEADER", "Header values must be strings.", `request.headers.x-bare-headers.${name}`);
        }
        headers.append(name, item);
      }
    } else {
      throw new BareError(400, "INVALID_BARE_HEADER", "Header values must be strings or arrays of strings.", `request.headers.x-bare-headers.${name}`);
    }
  }
  return headers;
}

function setSplitHeader(target: Headers, name: string, value: string): void {
  if (value.length <= SPLIT_AT) {
    target.set(name, value);
    return;
  }
  let index = 0;
  for (let offset = 0; offset < value.length; offset += SPLIT_AT) {
    target.set(`${name}-${index++}`, `;${value.slice(offset, offset + SPLIT_AT)}`);
  }
}

function getSetCookies(headers: Headers): string[] {
  const getter = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getter === "function") return getter.call(headers);
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

function remoteHeadersJson(upstream: Response): string {
  const result: Record<string, string | string[]> = {};
  for (const [name, value] of upstream.headers) {
    const lower = name.toLowerCase();
    if (RESPONSE_HEADER_BLOCKLIST.has(lower) || lower === "set-cookie") continue;
    const current = result[lower];
    result[lower] = current === undefined ? value : Array.isArray(current) ? [...current, value] : [current, value];
  }
  const setCookies = getSetCookies(upstream.headers);
  if (setCookies.length > 0) result["set-cookie"] = setCookies;
  return JSON.stringify(result);
}

function proxiedResponse(upstream: Response, request: Request): Response {
  const headers = corsHeaders(request);
  headers.set("cache-control", "no-store");
  headers.set("content-type", "application/octet-stream");
  headers.set("x-bare-status", String(upstream.status));
  headers.set("x-bare-status-text", upstream.statusText || "");
  setSplitHeader(headers, "x-bare-headers", remoteHeadersJson(upstream));
  const body = NULL_BODY_STATUS.has(upstream.status) ? null : upstream.body;
  return new Response(body, { status: 200, headers });
}

async function tunnelHttp(request: Request, remote: URL): Promise<Response> {
  const bareHeaders = joinedBareHeaders(request.headers);
  const outgoing = parseRemoteHeaders(bareHeaders.get("x-bare-headers"));
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  const hasBody = method !== "GET" && method !== "HEAD";
  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers: outgoing,
    redirect: "manual",
  };
  if (hasBody && request.body) {
    init.body = request.body;
    init.duplex = "half";
  }
  let upstream: Response;
  try {
    upstream = await fetch(remote, init);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "The upstream request failed.";
    throw new BareError(502, "FETCH_FAILED", detail, "upstream");
  }
  return proxiedResponse(upstream, request);
}

function asMessage(event: MessageEvent): string | ArrayBuffer | ArrayBufferView {
  const data = event.data;
  if (typeof data === "string" || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return data;
  throw new Error("Unsupported WebSocket message type.");
}

async function tunnelWebSocket(request: Request): Promise<Response> {
  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();

  let remote: WebSocket | null = null;
  let connected = false;
  let closed = false;
  const handshakeTimer = setTimeout(() => {
    if (connected) return;
    closed = true;
    try {
      server.close(1002, "Handshake timeout");
    } catch {
      // Already closed.
    }
  }, 15_000);

  const shutdown = (code: number, reason: string) => {
    if (closed) return;
    closed = true;
    clearTimeout(handshakeTimer);
    try {
      remote?.close(code, reason);
    } catch {
      // Remote already closed.
    }
    try {
      server.close(code, reason);
    } catch {
      // Client already closed.
    }
  };

  server.addEventListener("message", (event) => {
    void (async () => {
      if (closed) return;
      const data = asMessage(event);
      if (!connected) {
        if (typeof data !== "string") {
          shutdown(1002, "First frame must be text");
          return;
        }
        let connect: {
          type?: string;
          remote?: string;
          protocols?: string[];
          headers?: Record<string, string>;
          forwardHeaders?: string[];
        };
        try {
          connect = JSON.parse(data);
        } catch {
          shutdown(1002, "Invalid handshake");
          return;
        }
        if (connect.type !== "connect" || typeof connect.remote !== "string") {
          shutdown(1002, "Invalid handshake");
          return;
        }
        let target: URL;
        try {
          target = parseRemote(connect.remote, ["ws:", "wss:"]);
        } catch {
          shutdown(1003, "Forbidden remote");
          return;
        }

        const headers = new Headers();
        for (const [name, value] of Object.entries(connect.headers ?? {})) {
          const lower = name.toLowerCase();
          if (
            REQUEST_HEADER_BLOCKLIST.has(lower) ||
            lower === "sec-websocket-key" ||
            lower === "sec-websocket-version" ||
            lower === "sec-websocket-extensions"
          ) {
            continue;
          }
          headers.set(name, String(value));
        }
        headers.set("upgrade", "websocket");
        headers.set("connection", "Upgrade");
        if (connect.protocols && connect.protocols.length > 0) {
          headers.set("sec-websocket-protocol", connect.protocols.join(", "));
        } else {
          headers.delete("sec-websocket-protocol");
        }

        // fetch() takes an HTTP URL plus an Upgrade header, not a ws: URL.
        const socketUrl = new URL(target.href);
        if (socketUrl.protocol === "wss:") socketUrl.protocol = "https:";
        else if (socketUrl.protocol === "ws:") socketUrl.protocol = "http:";
        let upstream: Response;
        try {
          upstream = await fetch(socketUrl, { headers, redirect: "manual" });
        } catch (error) {
          console.error("WebSocket upstream failed", socketUrl.host, error);
          shutdown(1011, "Upstream connect failed");
          return;
        }
        const socket = upstream.webSocket;
        if (upstream.status !== 101 || !socket) {
          shutdown(1011, "Upstream refused the WebSocket");
          return;
        }
        remote = socket;
        remote.accept();
        connected = true;
        clearTimeout(handshakeTimer);

        const protocol = upstream.headers.get("sec-websocket-protocol") ?? "";
        const cookies = getSetCookies(upstream.headers);
        server.send(JSON.stringify({ type: "open", protocol, setCookies: cookies }));

        remote.addEventListener("message", (message) => {
          if (closed) return;
          try {
            server.send(asMessage(message));
          } catch {
            shutdown(1011, "Client send failed");
          }
        });
        remote.addEventListener("close", (closeEvent) => {
          shutdown(closeEvent.code, closeEvent.reason);
        });
        remote.addEventListener("error", () => {
          shutdown(1011, "Remote error");
        });
        return;
      }
      try {
        remote?.send(data);
      } catch {
        shutdown(1011, "Remote send failed");
      }
    })();
  });

  server.addEventListener("close", () => shutdown(1000, ""));
  server.addEventListener("error", () => shutdown(1011, ""));

  return new Response(null, { status: 101, webSocket: client });
}

export async function handleBareRequest(request: Request): Promise<Response> {
  try {
    const upgrade = request.headers.get("upgrade");
    if (upgrade && upgrade.toLowerCase() === "websocket") {
      return await tunnelWebSocket(request);
    }
    const bareHeaders = joinedBareHeaders(request.headers);
    const remote = parseRemote(bareHeaders.get("x-bare-url"));
    return await tunnelHttp(request, remote);
  } catch (error) {
    if (error instanceof BareError) return errorResponse(error, request);
    const detail = error instanceof Error ? error.message : "Unknown proxy error.";
    return jsonError(500, "INTERNAL_ERROR", detail, request);
  }
}
