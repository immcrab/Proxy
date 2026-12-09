# Jax

A browser on GitHub Pages, with a Cloudflare Worker as its network tunnel.

Live at **[jd.owenis.me](https://jd.owenis.me/)**.

- **Front end** — static shell with tabs, address bar, history, bookmarks, panics and a new-tab page. Hosted on GitHub Pages at `jd.owenis.me`.
- **Engine** — [Scramjet](https://github.com/MercuryWorkshop/scramjet) 2.1 rewrites pages inside a service worker.
- **Backend** — `worker/` is a [Bare v3](https://github.com/tomphttp/specifications) tunnel on Cloudflare Workers. It handles HTTP and WebSocket traffic and streams bodies without buffering.

```
browser  ──  jd.owenis.me (GitHub Pages)
   │            service worker + Scramjet
   └──  fetch / WebSocket  ──  jax-proxy.<account>.workers.dev/bare/
                                    │
                                    └──  target site
```

## Deploy

### 1. Worker

```sh
cd worker
npm install
npx wrangler login
npx wrangler deploy
```

Wrangler prints the Worker URL, for example `https://jax-proxy.example.workers.dev`.

Check it:

```sh
curl https://jax-proxy.example.workers.dev/health
```

### 2. Front end

Set the Worker URL in `web/public/config.js`:

```js
backendUrl: "https://jax-proxy.example.workers.dev/bare/",
```

Then build and publish:

```sh
cd web
npm install
npm run build        # writes ../docs
```

The repository publishes `docs/` on `main` to GitHub Pages, with `CNAME` set to `jd.owenis.me`. The DNS CNAME for `jd.owenis.me` already points to `immcrab.github.io`.

The backend URL can also be changed after deploy in **Settings**, which stores it in local storage.

## Local development

Two terminals:

```sh
cd worker && npm install && npm run dev      # http://127.0.0.1:8787
cd web && npm install && npm run dev         # http://localhost:3000
```

Vite proxies `/bare` to the local Worker, so the shell works on one origin. Service workers need HTTPS outside localhost; the preview host is HTTPS.

## What works, and what does not

Scramjet supports YouTube, ChatGPT, Google, Reddit, Instagram, Discord and others. Regular YouTube video is not DRM-protected and can play, but YouTube and Google may show bot checks on datacenter IPs. **Netflix, Disney+ and paid Spotify will not** work, because Widevine checks the origin.

Known limits:

- Sites with aggressive bot detection (Cloudflare Turnstile, reCAPTCHA) may refuse a proxied login. That is the site's decision, not a bug here.
- WebSockets work through the Worker, but a Worker invocation has a wall-clock budget. Very long-lived sockets can be cut off.
- Cloudflare's free plan is 100,000 requests per day. A media-heavy page can use dozens of requests.
- The Worker sees target traffic in plaintext, because it terminates TLS. Do not send secrets through a proxy you do not operate.
- A public Worker URL can be used by anyone who finds it. Add a rate limit or a secret path if that matters.

## Layout

```
worker/src/index.ts   router and health
worker/src/bare.ts    Bare v3 HTTP + WebSocket tunnel, CORS, SSRF guards
web/src/main.ts       tabs, omnibox, start page, settings, panels
web/src/engine.ts     Scramjet boot and frame creation
web/src/store.ts      local history, bookmarks, session
web/src/normalize.ts  address-bar parser
web/public/           runtime config, service worker, CNAME
docs/                 built site served by GitHub Pages
```
