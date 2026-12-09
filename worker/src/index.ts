import { bareInfo, corsHeaders, handleBareRequest } from "./bare";

function json(body: unknown, status: number, cors: Headers): Response {
  const headers = new Headers(cors);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(body, null, 2), { status, headers });
}

function preflight(request: Request): Response {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const cors = corsHeaders(request);

    if (request.method === "OPTIONS") return preflight(request);

    if (url.pathname === "/" || url.pathname === "/health") {
      return json(
        {
          ok: true,
          service: "jax-proxy",
          version: "1.0.0",
          bare: "/bare/",
          now: new Date().toISOString(),
        },
        200,
        cors,
      );
    }

    if (url.pathname === "/bare") {
      const headers = new Headers(cors);
      headers.set("location", "/bare/");
      return new Response(null, { status: 308, headers });
    }

    if (url.pathname === "/bare/") {
      return json(bareInfo(), 200, cors);
    }

    if (url.pathname === "/bare/v3" || url.pathname === "/bare/v3/") {
      return handleBareRequest(request);
    }

    return json({ ok: false, error: "Not found" }, 404, cors);
  },
};
