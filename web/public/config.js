// Runtime config. Edit this file after deploying the Worker; no rebuild needed.
// backendUrl: the Worker origin plus /bare/ (for example https://jax-proxy.example.workers.dev/bare/).
// Leave it empty on localhost: the dev server proxies /bare/ to wrangler.
window.JAX_CONFIG = {
  backendUrl: "https://jax-proxy.cord-samba.workers.dev/bare/",
  search: "google",
  panicUrl: "https://classroom.google.com",
  cloak: false,
  saveHistory: true,
};
