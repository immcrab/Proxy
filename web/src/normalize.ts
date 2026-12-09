import { searchTemplate, type SearchEngine } from "./config";

export type ResolvedInput = {
  kind: "url" | "search" | "external" | "blocked" | "empty";
  url: string;
};

const LOOKS_LIKE_URL =
  /^(?:(?:(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:.]+\]|[^\s/?#@]+\.[^\s/?#@.]{2,})(?::\d+)?(?:[/?#]\S*)?)$/iu;

const BLOCKED_SCHEMES = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "filesystem:"]);
const PROXYABLE_SCHEMES = new Set(["http:", "https:"]);

function sharedHostIsBlocked(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "::" || host === "0.0.0.0") return true;
  if ([".local", ".internal", ".home.arpa", ".lan", ".localdomain"].some((s) => host.endsWith(s))) {
    return true;
  }
  const octets = host.split(".");
  if (octets.length === 4) {
    const parts = octets.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
    if (parts.every((part) => !Number.isNaN(part) && part <= 255)) {
      const [a = 0, b = 0] = parts;
      if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a === 192 && b === 0) return true;
      if (a === 198 && (b === 18 || b === 19)) return true;
      if (a >= 224) return true;
    }
  }
  if (host.includes(":")) {
    if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  }
  return false;
}

export function resolveInput(raw: string, engine: SearchEngine): ResolvedInput {
  const input = raw.trim();
  if (!input) return { kind: "empty", url: "" };

  if (LOOKS_LIKE_URL.test(input)) {
    try {
      const url = new URL(`https://${input}`);
      if (!url.username && !url.password && !sharedHostIsBlocked(url.hostname)) {
        return { kind: "url", url: url.href };
      }
      return { kind: "blocked", url: "" };
    } catch {
      // Fall through to the generic checks.
    }
  }

  const firstToken = input.split(/[:/?#]/, 1)[0] ?? "";
  if (firstToken && sharedHostIsBlocked(firstToken)) return { kind: "blocked", url: "" };

  if (/^[a-z][a-z0-9+.-]*:/i.test(input)) {
    try {
      const parsed = new URL(input);
      if (
        parsed.username ||
        parsed.password ||
        BLOCKED_SCHEMES.has(parsed.protocol) ||
        (PROXYABLE_SCHEMES.has(parsed.protocol) && sharedHostIsBlocked(parsed.hostname))
      ) {
        return { kind: "blocked", url: "" };
      }
      if (PROXYABLE_SCHEMES.has(parsed.protocol)) return { kind: "url", url: parsed.href };
      if (parsed.protocol === "mailto:" || parsed.protocol === "tel:") {
        return { kind: "external", url: parsed.href };
      }
      return { kind: "blocked", url: "" };
    } catch {
      return { kind: "blocked", url: "" };
    }
  }

  const template = searchTemplate(engine);
  return {
    kind: "search",
    url: template.replace("%s", encodeURIComponent(input)),
  };
}

export function formatUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.host.replace(/^www\./, "");
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return host + path + parsed.search + parsed.hash;
  } catch {
    return url;
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
