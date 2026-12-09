# Jax

A browser on GitHub Pages, with a Cloudflare Worker as its network tunnel.

Live at **[jd.owenis.me](https://jd.owenis.me/)**.

- **Front end** — static shell with tabs, address bar, history, bookmarks, panics and a new-tab page. Hosted on GitHub Pages at `jd.owenis.me`.
- **Engine** — [Scramjet](https://github.com/MercuryWorkshop/scramjet) 2.1 rewrites pages inside a service worker.
- **Backend** — `worker/` is a [Bare v3](https://github.com/tomphttp/specifications) tunnel on Cloudflare Workers. It handles HTTP and WebSocket traffic and streams bodies without buffering.

```
browser  ──  jd.owenis.me (GitHub Pages)
   │            service worker + Scramjet
   └──  fetch / WebSocket  ──  jd.imcrabfr.workers.dev/bare/
                                    │
                                    └──  target site
```

## Deploy

### 1. Worker

The ready-to-deploy build is **`worker/worker.js`**. It is one file with no imports.

1. In the Cloudflare dashboard, open **Workers & Pages** and create a Worker named **`jd`**.
2. Replace the starter code with `worker/worker.js` and select **Deploy**.
3. Make sure the account's `workers.dev` subdomain is **`imcrabfr`**.

The Worker is then at `https://jd.imcrabfr.workers.dev`, and the proxy endpoint is `https://jd.imcrabfr.workers.dev/bare/`.

Check it:

```sh
curl https://jd.imcrabfr.workers.dev/health
```

To build the single file again after a source change:

```sh
cd worker
npm install
npm run bundle        # writes worker/worker.js
npx wrangler login
npx wrangler deploy   # optional: deploy from the CLI
```

`worker/wrangler.toml` uses the name `jd`. The CLI deploys `src/index.ts` directly; `worker/worker.js` is the same code bundled for the dashboard.

### 2. Front end

Set the Worker URL in `web/public/config.js`:

```js
backendUrl: "https://jd.imcrabfr.workers.dev/bare/",
```

Then build and publish:

```sh
cd web
npm install
npm run build        # writes ../docs
```

The repository publishes `docs/` on `main` to GitHub Pages, with `CNAME` set to `jd.owenis.me`. The DNS CNAME for `jd.owenis.me` already points to `immcrab.github.io`.

`scripts/sync-engine.mjs` also patches the copied Scramjet bundle so that repeated `Set-Cookie` headers are stored. Without this patch, Google sign-in and other cookie-based logins fail.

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
- Khan Academy answers the Worker's shared egress address with a Fastly client challenge on every HTML page. The challenge script also rejects that address, so the real site cannot load. Wikipedia works. Google Classroom's landing page loads and its Google sign-in step works; classes and assignments need a real Google account.
- WebSockets work through the Worker, but a Worker invocation has a wall-clock budget. Very long-lived sockets can be cut off.
- Cloudflare's free plan is 100,000 requests per day. A media-heavy page can use dozens of requests.
- The Worker sees target traffic in plaintext, because it terminates TLS. Do not send secrets through a proxy you do not operate.
- A public Worker URL can be used by anyone who finds it. Add a rate limit or a secret path if that matters.

## Layout

```
worker/worker.js      single-file Worker for the Cloudflare dashboard
worker/src/index.ts   router and health
worker/src/bare.ts    Bare v3 HTTP + WebSocket tunnel, CORS, SSRF guards
web/src/main.ts       tabs, omnibox, start page, settings, panels
web/src/engine.ts     Scramjet boot and frame creation
web/src/store.ts      local history, bookmarks, session
web/src/normalize.ts  address-bar parser
web/public/           runtime config, service worker, CNAME
docs/                 built site served by GitHub Pages
```
