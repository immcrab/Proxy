export type SearchEngine = "google" | "duckduckgo" | "bing";

export interface JaxConfig {
  backendUrl: string;
  search: SearchEngine;
  panicUrl: string;
  cloak: boolean;
  saveHistory: boolean;
}

declare global {
  interface Window {
    JAX_CONFIG?: Partial<JaxConfig>;
  }
}

const SETTINGS_KEY = "jax.settings.v1";

export const DEFAULTS: JaxConfig = {
  backendUrl: "",
  search: "google",
  panicUrl: "https://classroom.google.com",
  cloak: false,
  saveHistory: true,
};

export const SEARCH_TEMPLATES: Record<SearchEngine, string> = {
  google: "https://www.google.com/search?q=%s",
  duckduckgo: "https://duckduckgo.com/?q=%s",
  bing: "https://www.bing.com/search?q=%s",
};

export const SEARCH_LABELS: Record<SearchEngine, string> = {
  google: "Google",
  duckduckgo: "DuckDuckGo",
  bing: "Bing",
};

export function searchTemplate(engine: SearchEngine): string {
  return SEARCH_TEMPLATES[engine] ?? SEARCH_TEMPLATES.google;
}

function pickDefined(source: Partial<JaxConfig> | undefined): Partial<JaxConfig> {
  if (!source) return {};
  const result: Partial<JaxConfig> = {};
  if (typeof source.backendUrl === "string") result.backendUrl = source.backendUrl;
  if (source.search === "google" || source.search === "duckduckgo" || source.search === "bing") {
    result.search = source.search;
  }
  if (typeof source.panicUrl === "string") result.panicUrl = source.panicUrl;
  if (typeof source.cloak === "boolean") result.cloak = source.cloak;
  if (typeof source.saveHistory === "boolean") result.saveHistory = source.saveHistory;
  return result;
}

function readStored(): Partial<JaxConfig> {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return {};
    return pickDefined(JSON.parse(raw) as Partial<JaxConfig>);
  } catch {
    return {};
  }
}

export function loadConfig(): JaxConfig {
  return { ...DEFAULTS, ...pickDefined(window.JAX_CONFIG), ...readStored() };
}

export function saveConfig(config: JaxConfig): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
  } catch {
    // Storage can be unavailable in private mode; the session still works.
  }
}

export function normalizeBackend(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const url = new URL(withScheme);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("The backend must be an http or https address.");
  }
  let path = url.pathname.replace(/\/+$/, "");
  if (path.endsWith("/bare/v3")) path = path.slice(0, -"/v3".length);
  if (!path.endsWith("/bare")) path = `${path}/bare`;
  url.pathname = `${path}/`;
  url.search = "";
  url.hash = "";
  return url.href;
}

export function isPreviewHost(): boolean {
  const host = location.hostname;
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.endsWith(".agent37.app") ||
    host.endsWith(".freebuff.site") ||
    host.endsWith(".local")
  );
}

export function resolveBackend(config: JaxConfig): string | null {
  const configured = config.backendUrl.trim();
  if (configured) {
    try {
      return normalizeBackend(configured);
    } catch {
      return null;
    }
  }
  if (isPreviewHost()) return new URL("/bare/", location.href).href;
  return null;
}

export async function pingBackend(backend: string, timeoutMs = 6000): Promise<number> {
  // The Bare directory itself returns JSON, so this works both cross-origin and
  // through the dev proxy, unlike /health which only exists on the Worker origin.
  const started = performance.now();
  const response = await fetch(backend, {
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Health check returned ${response.status}`);
  const info = (await response.json()) as { versions?: unknown };
  if (!Array.isArray(info.versions)) throw new Error("The backend did not answer like a Bare server.");
  return Math.round(performance.now() - started);
}
