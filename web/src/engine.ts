export interface FrameHandlers {
  onUrl: (url: string) => void;
  onNewTab: (url: string) => void;
}

export interface ProxyFrame {
  go: (url: string) => void;
  back: () => void;
  forward: () => void;
  reload: () => void;
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.append(script);
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
  ]);
}

// Some hosts put the shell and the tunnel behind one authenticated gateway and
// reject credential-less requests. The Bare client hardcodes credentials: "omit".
// Send cookies only when the tunnel is on this exact origin; a Worker URL is
// cross-origin, so production traffic is untouched.
async function importTransport(): Promise<unknown> {
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    try {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, location.href);
      if (url.origin === location.origin && url.pathname.startsWith("/bare/")) {
        return nativeFetch(input, { ...init, credentials: "same-origin" });
      }
    } catch {
      // Fall through to the original fetch.
    }
    return nativeFetch(input, init);
  }) as typeof fetch;
  try {
    return await import(/* @vite-ignore */ new URL("/baremod/index.mjs", location.href).href);
  } finally {
    globalThis.fetch = nativeFetch;
  }
}

export class ProxyEngine {
  private controller: {
    frames: unknown[];
    createFrame: (element: HTMLIFrameElement, options: unknown) => ProxyFrame;
    wait: () => Promise<void>;
  } | null = null;
  private booting = false;

  get ready(): boolean {
    return this.controller !== null;
  }

  async boot(backend: string): Promise<void> {
    if (this.controller || this.booting) return;
    this.booting = true;
    try {
      if (!("serviceWorker" in navigator)) {
        throw new Error("This browser does not support service workers.");
      }
      const registration = await navigator.serviceWorker.register("/sw.js", {
        scope: "/",
        updateViaCache: "none",
      });
      await withTimeout(
        navigator.serviceWorker.ready,
        10_000,
        "The service worker did not start. The site must run on HTTPS.",
      );
      if (!navigator.serviceWorker.controller) {
        await withTimeout(
          new Promise<void>((resolve) => {
            navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), {
              once: true,
            });
          }),
          10_000,
          "The service worker did not take control. Reload the page and try again.",
        );
      }
      const worker = navigator.serviceWorker.controller ?? registration.active;
      if (!worker) throw new Error("The service worker is not active.");

      await loadScript("/scram/scramjet.js");
      await loadScript("/controller/controller.api.js");
      await loadScript("/utils/scramjet-utils.js");

      const api = (window as unknown as Record<string, any>).$scramjetController;
      if (!api || !api.Controller) {
        throw new Error("The proxy engine did not load. Check that /scram/scramjet.js is reachable.");
      }

      const module = (await importTransport()) as { default?: unknown };
      const BareClient = module.default;
      if (typeof BareClient !== "function") {
        throw new Error("The Bare transport did not load.");
      }
      const transport = new (BareClient as new (url: URL) => unknown)(new URL(backend));

      const controller = new api.Controller({
        serviceworker: worker,
        transport,
        config: {
          scramjetPath: "/scram/scramjet.js",
          wasmPath: "/scram/scramjet.wasm",
          injectPath: "/controller/controller.inject.js",
        },
      }) as {
        frames: unknown[];
        createFrame: (element: HTMLIFrameElement, options: unknown) => ProxyFrame;
        wait: () => Promise<void>;
      };

      await withTimeout(controller.wait(), 20_000, "The proxy engine timed out while starting.");
      this.controller = controller;
    } finally {
      this.booting = false;
    }
  }

  createFrame(element: HTMLIFrameElement, handlers: FrameHandlers): ProxyFrame {
    if (!this.controller) throw new Error("The proxy engine is not ready.");
    const utils = (window as unknown as Record<string, any>).$scramjetUtils;
    if (!utils) throw new Error("The proxy utilities did not load.");
    const plugins = [
      new utils.HttpCachePlugin(),
      new utils.UrlWatcherPlugin((url: string) => handlers.onUrl(url)),
      new utils.EventHandlerPlugin(),
      new utils.LinkHandlerPlugin((url: string) => handlers.onNewTab(url)),
    ];
    return this.controller.createFrame(element, { plugins });
  }

  removeFrame(frame: ProxyFrame | null): void {
    if (!frame || !this.controller) return;
    const index = this.controller.frames.indexOf(frame);
    if (index >= 0) this.controller.frames.splice(index, 1);
  }

  startKeepalive(): () => void {
    const timer = window.setInterval(() => {
      navigator.serviceWorker.controller?.postMessage("keepalive");
    }, 15_000);
    return () => window.clearInterval(timer);
  }
}
