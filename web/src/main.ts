import "./style.css";
import { icon } from "./icons";
import {
  DEFAULTS,
  SEARCH_LABELS,
  loadConfig,
  normalizeBackend,
  pingBackend,
  resolveBackend,
  saveConfig,
  type JaxConfig,
  type SearchEngine,
} from "./config";
import { Store, type Visit } from "./store";
import { formatUrl, hostOf, resolveInput } from "./normalize";
import { ProxyEngine, type ProxyFrame } from "./engine";

interface Tab {
  id: string;
  title: string;
  url: string;
  loading: boolean;
  start: boolean;
  pendingUrl: string;
  iframe: HTMLIFrameElement;
  frame: ProxyFrame | null;
  entries: { url: string; title: string }[];
  index: number;
}

const SHORTCUTS = [
  { name: "YouTube", url: "https://www.youtube.com/", letter: "Y", color: "#ff2d55" },
  { name: "ChatGPT", url: "https://chatgpt.com/", letter: "G", color: "#10a37f" },
  { name: "DeepSeek", url: "https://chat.deepseek.com/", letter: "D", color: "#4d6bfe" },
  { name: "Google", url: "https://www.google.com/", letter: "G", color: "#4285f4" },
  { name: "Discord", url: "https://discord.com/app", letter: "D", color: "#5865f2" },
  { name: "Reddit", url: "https://www.reddit.com/", letter: "R", color: "#ff4500" },
  { name: "Spotify", url: "https://open.spotify.com/", letter: "S", color: "#1db954" },
  { name: "Wikipedia", url: "https://en.wikipedia.org/", letter: "W", color: "#9aa3b8" },
] as const;

const HUE_POOL = [262, 190, 330, 152, 24, 210, 285, 44];

const JAX_ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%238b5cf6'/%3E%3Cstop offset='1' stop-color='%2322d3ee'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='64' height='64' rx='16' fill='url(%23g)'/%3E%3Cpath d='M38 14v24a10 10 0 0 1-20 0' fill='none' stroke='white' stroke-width='7' stroke-linecap='round'/%3E%3C/svg%3E";

const CLOAK_ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%230f9d58'/%3E%3Crect x='14' y='18' width='36' height='28' rx='3' fill='none' stroke='white' stroke-width='4'/%3E%3Cpath d='M22 28h20M22 36h12' stroke='white' stroke-width='3' stroke-linecap='round'/%3E%3C/svg%3E";

function must<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
}

function query<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element ${selector}`);
  return element;
}

function letterFor(url: string): string {
  const host = hostOf(url);
  const ch = host.replace(/^[^a-z0-9]+/i, "").charAt(0);
  return (ch || "J").toUpperCase();
}

function hueFor(url: string): number {
  const host = hostOf(url);
  let hash = 0;
  for (let index = 0; index < host.length; index += 1) {
    hash = (hash * 31 + host.charCodeAt(index)) >>> 0;
  }
  return HUE_POOL[hash % HUE_POOL.length] ?? 262;
}

function timeAgo(at: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(at);
}

class App {
  private config: JaxConfig = loadConfig();
  private store = new Store();
  private engine = new ProxyEngine();
  private backend: string | null;
  private engineReady = false;
  private engineBooting = false;
  private tabs: Tab[] = [];
  private activeId = "";
  private seq = 0;
  private tabEls = new Map<string, HTMLElement>();
  private omniFocused = false;
  private toastTimer = 0;
  private sessionTimer = 0;
  private keepaliveStop: (() => void) | null = null;
  private iconLink: HTMLLinkElement | null = null;

  private readonly chrome = must<HTMLElement>("chrome");
  private readonly tabsEl = must<HTMLElement>("tabs");
  private readonly framesEl = must<HTMLElement>("frames");
  private readonly startEl = must<HTMLElement>("start");
  private readonly omni = must<HTMLInputElement>("omnibox");
  private readonly backBtn = must<HTMLButtonElement>("back");
  private readonly forwardBtn = must<HTMLButtonElement>("forward");
  private readonly reloadBtn = must<HTMLButtonElement>("reload");
  private readonly homeBtn = must<HTMLButtonElement>("home");
  private readonly bookmarkBtn = must<HTMLButtonElement>("bookmark");
  private readonly panicBtn = must<HTMLButtonElement>("panic");
  private readonly menuBtn = must<HTMLButtonElement>("menu");
  private readonly newTabBtn = must<HTMLButtonElement>("new-tab");
  private readonly clockEl = must<HTMLElement>("clock");
  private readonly dateEl = must<HTMLElement>("date");
  private readonly greetingEl = must<HTMLElement>("greeting");
  private readonly shortcutsEl = must<HTMLElement>("shortcuts");
  private readonly recentEl = must<HTMLElement>("recent");
  private readonly recentBlock = must<HTMLElement>("recent-block");
  private readonly searchForm = must<HTMLFormElement>("search-form");
  private readonly searchInput = must<HTMLInputElement>("start-search");
  private readonly statusDot = must<HTMLElement>("status-dot");
  private readonly statusText = must<HTMLElement>("status-text");
  private readonly statusAction = must<HTMLButtonElement>("status-action");
  private readonly backdrop = must<HTMLElement>("backdrop");
  private readonly panel = must<HTMLElement>("panel");
  private readonly modal = must<HTMLElement>("modal");
  private readonly toastEl = must<HTMLElement>("toast");

  constructor() {
    this.backend = resolveBackend(this.config);
    this.iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  }

  boot(): void {
    for (const element of document.querySelectorAll<HTMLElement>("[data-icon]")) {
      element.innerHTML = icon(element.dataset.icon ?? "globe");
    }
    this.renderShortcuts();
    this.bindChrome();
    this.tick();
    window.setInterval(() => this.tick(), 1000);
    window.setInterval(() => this.pollTitle(), 1000);
    window.setInterval(() => this.measureLatency(), 60_000);
    this.restoreSession();
    this.renderTabs();
    this.sync();
    this.applyDocumentChrome();

    if (this.backend) {
      void this.bootEngine();
    } else {
      this.setStatus("warn", "Backend not configured");
    }
  }

  private get active(): Tab | undefined {
    return this.tabs.find((tab) => tab.id === this.activeId);
  }

  private restoreSession(): void {
    const session = this.store.readSession();
    if (!session) {
      this.addTab({ activate: true });
      return;
    }
    for (const saved of session.tabs) {
      this.addTab({ url: saved.url, title: saved.title, activate: false, restore: true });
    }
    const active = this.tabs[session.active] ?? this.tabs[0];
    if (active) this.selectTab(active.id);
  }

  private addTab(options: { url?: string; title?: string; activate?: boolean; restore?: boolean } = {}): Tab {
    const url = options.url ?? "";
    const iframe = document.createElement("iframe");
    iframe.className = "frame";
    iframe.setAttribute("title", "Proxied page");
    iframe.setAttribute(
      "sandbox",
      "allow-forms allow-modals allow-popups allow-presentation allow-same-origin allow-scripts allow-downloads allow-storage-access-by-user-activation",
    );
    iframe.setAttribute(
      "allow",
      "autoplay; clipboard-read; clipboard-write; encrypted-media; fullscreen; picture-in-picture",
    );
    iframe.setAttribute("referrerpolicy", "no-referrer");
    this.framesEl.append(iframe);

    const tab: Tab = {
      id: `tab-${++this.seq}`,
      title: options.title || "New tab",
      url: options.restore ? "" : url,
      loading: false,
      start: options.restore ? true : !url,
      pendingUrl: url,
      iframe,
      frame: null,
      entries: [],
      index: -1,
    };

    this.tabs.push(tab);
    this.renderTabs();
    if (options.activate !== false) this.selectTab(tab.id);
    this.scheduleSave();
    return tab;
  }

  private selectTab(id: string): void {
    const tab = this.tabs.find((item) => item.id === id);
    if (!tab) return;
    this.activeId = id;
    this.sync();
    this.tabEls.get(id)?.scrollIntoView({ inline: "nearest", block: "nearest" });
    if (tab.pendingUrl && this.engineReady) {
      const pending = tab.pendingUrl;
      tab.pendingUrl = "";
      this.loadUrl(tab, pending);
    }
    this.scheduleSave();
  }

  private closeTab(id: string): void {
    const index = this.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const [closed] = this.tabs.splice(index, 1);
    if (closed) {
      this.engine.removeFrame(closed.frame);
      closed.iframe.remove();
    }
    this.tabEls.get(id)?.remove();
    this.tabEls.delete(id);
    if (this.activeId === id) {
      const next = this.tabs[index] ?? this.tabs[index - 1];
      this.activeId = next?.id ?? "";
      if (next) this.selectTab(next.id);
    }
    if (this.tabs.length === 0) this.addTab({ activate: true });
    this.renderTabs();
    this.sync();
    this.scheduleSave();
  }

  private renderTabs(): void {
    this.tabsEl.replaceChildren();
    this.tabEls.clear();
    for (const tab of this.tabs) {
      const element = document.createElement("div");
      element.className = "tab";
      element.setAttribute("role", "tab");
      element.tabIndex = 0;
      element.dataset.id = tab.id;
      element.innerHTML = `
        <span class="tab-favicon"></span>
        <span class="tab-title"></span>
        <span class="tab-spinner" aria-hidden="true"></span>
        <span class="tab-close" role="button" aria-label="Close tab" title="Close tab">${icon("close", 12)}</span>
      `;
      element.addEventListener("click", (event) => {
        if ((event.target as HTMLElement).closest(".tab-close")) return;
        this.selectTab(tab.id);
      });
      element.addEventListener("auxclick", (event) => {
        if (event.button === 1) {
          event.preventDefault();
          this.closeTab(tab.id);
        }
      });
      element.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          this.selectTab(tab.id);
        }
      });
      query<HTMLElement>(element, ".tab-close").addEventListener("click", (event) => {
        event.stopPropagation();
        this.closeTab(tab.id);
      });
      this.tabsEl.append(element);
      this.tabEls.set(tab.id, element);
      this.updateTabElement(tab);
    }
  }

  private updateTabElement(tab: Tab): void {
    const element = this.tabEls.get(tab.id);
    if (!element) return;
    element.classList.toggle("is-active", tab.id === this.activeId);
    element.classList.toggle("is-loading", tab.loading);
    const title = query<HTMLElement>(element, ".tab-title");
    title.textContent = tab.start ? "New tab" : tab.title || hostOf(tab.url) || "Loading";
    const favicon = query<HTMLElement>(element, ".tab-favicon");
    if (tab.start) {
      favicon.textContent = "J";
      favicon.style.background = "linear-gradient(135deg, #8b5cf6, #22d3ee)";
    } else {
      favicon.textContent = letterFor(tab.url);
      favicon.style.background = `hsl(${hueFor(tab.url)} 70% 45%)`;
    }
    element.title = tab.title || "New tab";
  }

  private sync(): void {
    const tab = this.active;
    const showStart = !tab || tab.start;
    this.startEl.classList.toggle("is-hidden", !showStart);
    for (const item of this.tabs) {
      const active = item.id === this.activeId && !item.start;
      item.iframe.classList.toggle("is-active", active);
      this.updateTabElement(item);
    }
    this.chrome.classList.toggle("is-loading", Boolean(tab?.loading));
    this.backBtn.disabled = !tab || tab.index <= 0;
    this.forwardBtn.disabled = !tab || tab.index >= tab.entries.length - 1;
    this.reloadBtn.disabled = !tab?.url;
    this.homeBtn.disabled = !tab;
    const bookmarked = tab && tab.url ? this.store.isBookmarked(tab.url) : false;
    this.bookmarkBtn.classList.toggle("is-on", bookmarked);
    this.bookmarkBtn.setAttribute("aria-pressed", String(bookmarked));
    this.syncOmnibox();
    this.applyDocumentChrome();
    if (showStart) this.renderRecent();
  }

  private syncOmnibox(): void {
    if (this.omniFocused) return;
    const tab = this.active;
    this.omni.value = tab && !tab.start && tab.url ? formatUrl(tab.url) : "";
  }

  private applyDocumentChrome(): void {
    if (this.config.cloak) {
      document.title = "Google Classroom";
      if (this.iconLink) this.iconLink.href = CLOAK_ICON;
      return;
    }
    if (this.iconLink) this.iconLink.href = JAX_ICON;
    const tab = this.active;
    document.title = tab && !tab.start ? `${tab.title || hostOf(tab.url) || "Loading"} · Jax` : "Jax";
  }

  private setStatus(kind: "pending" | "online" | "offline" | "warn", text: string): void {
    this.statusDot.className = `dot ${kind}`;
    this.statusText.textContent = text;
  }

  private async bootEngine(): Promise<void> {
    if (this.engineReady || this.engineBooting || !this.backend) return;
    this.engineBooting = true;
    this.setStatus("pending", "Connecting to the edge…");
    try {
      await this.engine.boot(this.backend);
      this.engineReady = true;
      this.setStatus("online", "Edge online");
      this.keepaliveStop?.();
      this.keepaliveStop = this.engine.startKeepalive();
      void this.measureLatency();
      const tab = this.active;
      if (tab?.pendingUrl) {
        const pending = tab.pendingUrl;
        tab.pendingUrl = "";
        this.loadUrl(tab, pending);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      this.setStatus("offline", "Proxy engine offline");
      this.toast(`Proxy failed: ${message}`, "bad");
    } finally {
      this.engineBooting = false;
    }
  }

  private async measureLatency(): Promise<void> {
    if (!this.backend || !this.engineReady) return;
    try {
      const ms = await pingBackend(this.backend, 5000);
      this.setStatus("online", `Edge online · ${ms} ms`);
    } catch {
      this.setStatus("warn", "Edge is not answering");
    }
  }

  private ensureFrame(tab: Tab): ProxyFrame {
    if (!tab.frame) {
      tab.frame = this.engine.createFrame(tab.iframe, {
        onUrl: (url) => this.handleFrameUrl(tab, url),
        onNewTab: (url) => this.openLink(url),
      });
      tab.iframe.addEventListener("load", () => {
        tab.loading = false;
        this.updateTabElement(tab);
        if (tab.id === this.activeId) this.chrome.classList.remove("is-loading");
        const title = this.readTitle(tab);
        if (title) this.handleTitle(tab, title);
        this.bindFrameLinks(tab);
      });
    }
    return tab.frame;
  }

  private loadUrl(tab: Tab, url: string): void {
    if (!this.backend) {
      this.openSettings("Add the Worker URL to start browsing.");
      return;
    }
    if (!this.engineReady) {
      tab.pendingUrl = url;
      tab.start = false;
      tab.loading = true;
      tab.url = url;
      tab.title = hostOf(url) || "Loading";
      this.sync();
      this.toast("Waking up the proxy…");
      void this.bootEngine();
      return;
    }
    try {
      tab.start = false;
      tab.loading = true;
      tab.url = url;
      tab.title = hostOf(url) || "Loading";
      const base = tab.entries.slice(0, tab.index + 1);
      base.push({ url, title: tab.title });
      tab.entries = base;
      tab.index = base.length - 1;
      this.ensureFrame(tab).go(url);
      this.sync();
      this.scheduleSave();
    } catch (error) {
      tab.loading = false;
      this.toast(error instanceof Error ? error.message : "Could not open that page.", "bad");
      this.sync();
    }
  }

  private handleFrameUrl(tab: Tab, url: string): void {
    if (!/^https?:/i.test(url)) return;
    if (!this.tabs.includes(tab)) return;
    tab.url = url;
    tab.loading = false;
    const current = tab.entries[tab.index];
    if (!current || current.url !== url) {
      const base = tab.entries.slice(0, tab.index + 1);
      const last = base[base.length - 1];
      if (last && last.url === url) {
        base[base.length - 1] = { url, title: tab.title };
      } else {
        base.push({ url, title: tab.title || hostOf(url) });
      }
      tab.entries = base;
      tab.index = base.length - 1;
    }
    if (this.config.saveHistory) {
      this.store.addVisit(url, tab.title || hostOf(url));
    }
    if (tab.id === this.activeId) this.sync();
    this.updateTabElement(tab);
    this.scheduleSave();
  }

  private handleTitle(tab: Tab, rawTitle: string): void {
    const title = rawTitle.replace(/\s+/g, " ").trim().slice(0, 160);
    if (!title || title === tab.title) return;
    tab.title = title;
    const entry = tab.entries[tab.index];
    if (entry) entry.title = title;
    this.store.updateTitle(tab.url, title);
    this.updateTabElement(tab);
    if (tab.id === this.activeId) this.applyDocumentChrome();
    this.scheduleSave();
  }

  private readTitle(tab: Tab): string {
    try {
      return tab.iframe.contentDocument?.title ?? "";
    } catch {
      return "";
    }
  }

  // The engine's link plugin only sees anchors added after it starts, so links
  // in the first HTML (often target="_blank") opened the real site directly.
  // Catch those clicks at the frame document and open them in a proxied tab.
  private bindFrameLinks(tab: Tab): void {
    let doc: (Document & { __jaxLinks?: boolean }) | null = null;
    try {
      doc = tab.iframe.contentDocument as (Document & { __jaxLinks?: boolean }) | null;
    } catch {
      return;
    }
    if (!doc || doc.__jaxLinks) return;
    doc.__jaxLinks = true;
    doc.addEventListener("click", (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const target = event.target as Element | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.hasAttribute("download")) return;
      const href = anchor.href;
      if (!/^https?:/i.test(href)) return;
      event.preventDefault();
      this.openLink(href);
    });
  }

  private pollTitle(): void {
    const tab = this.active;
    if (!tab || tab.start || !tab.frame) return;
    const title = this.readTitle(tab);
    if (title) this.handleTitle(tab, title);
  }

  private openLink(url: string): void {
    if (!/^https?:/i.test(url)) return;
    this.addTab({ url, activate: true });
  }

  private navigate(raw: string): void {
    const tab = this.active;
    if (!tab) return;
    const result = resolveInput(raw, this.config.search);
    if (result.kind === "empty") {
      this.toast("Type an address or a search.");
      return;
    }
    if (result.kind === "blocked") {
      this.toast("That address cannot go through the proxy.", "warn");
      return;
    }
    if (result.kind === "external") {
      location.assign(result.url);
      return;
    }
    this.loadUrl(tab, result.url);
  }

  private goBack(): void {
    const tab = this.active;
    if (!tab || tab.index <= 0) return;
    tab.index -= 1;
    const entry = tab.entries[tab.index];
    if (!entry) return;
    if (!entry.url) {
      tab.start = true;
      tab.url = "";
      tab.loading = false;
      this.sync();
      return;
    }
    if (!this.engineReady) return;
    tab.start = false;
    tab.url = entry.url;
    tab.title = entry.title || hostOf(entry.url) || "Loading";
    tab.loading = true;
    this.ensureFrame(tab).go(entry.url);
    this.sync();
  }

  private goForward(): void {
    const tab = this.active;
    if (!tab || tab.index >= tab.entries.length - 1) return;
    tab.index += 1;
    const entry = tab.entries[tab.index];
    if (!entry) return;
    if (!entry.url) {
      tab.start = true;
      tab.url = "";
      this.sync();
      return;
    }
    if (!this.engineReady) return;
    tab.start = false;
    tab.url = entry.url;
    tab.title = entry.title || hostOf(entry.url) || "Loading";
    tab.loading = true;
    this.ensureFrame(tab).go(entry.url);
    this.sync();
  }

  private reload(): void {
    const tab = this.active;
    if (!tab?.url || !tab.frame) return;
    tab.loading = true;
    try {
      tab.frame.reload();
    } catch {
      // The frame may not have a document yet.
    }
    this.sync();
  }

  private home(): void {
    const tab = this.active;
    if (!tab) return;
    tab.entries = tab.entries.slice(0, tab.index + 1);
    tab.entries.push({ url: "", title: "New tab" });
    tab.index = tab.entries.length - 1;
    tab.start = true;
    tab.url = "";
    tab.loading = false;
    this.sync();
    this.scheduleSave();
    this.searchInput.focus();
  }

  private openShortcut(url: string): void {
    this.navigate(url);
  }

  private renderShortcuts(): void {
    for (const shortcut of SHORTCUTS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "shortcut";
      button.innerHTML = `
        <span class="tile" style="--tile:${shortcut.color}">${shortcut.letter}</span>
        <span class="shortcut-name"></span>
      `;
      query<HTMLElement>(button, ".shortcut-name").textContent = shortcut.name;
      button.addEventListener("click", () => this.openShortcut(shortcut.url));
      this.shortcutsEl.append(button);
    }
  }

  private renderRecent(): void {
    const seen = new Set<string>();
    const recent: Visit[] = [];
    for (const visit of this.store.history) {
      const host = hostOf(visit.url);
      if (!host || seen.has(host)) continue;
      seen.add(host);
      recent.push(visit);
      if (recent.length >= 6) break;
    }
    this.recentEl.replaceChildren();
    this.recentBlock.hidden = recent.length === 0;
    for (const visit of recent) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chip";
      const badge = document.createElement("span");
      badge.className = "chip-dot";
      badge.style.background = `hsl(${hueFor(visit.url)} 70% 50%)`;
      const label = document.createElement("span");
      label.textContent = hostOf(visit.url);
      button.append(badge, label);
      button.addEventListener("click", () => this.navigate(visit.url));
      this.recentEl.append(button);
    }
  }

  private tick(): void {
    const now = new Date();
    this.clockEl.textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    this.dateEl.textContent = now.toLocaleDateString([], {
      weekday: "long",
      month: "long",
      day: "numeric",
    });
    const hour = now.getHours();
    this.greetingEl.textContent =
      hour < 5 ? "Still up?" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  }

  private scheduleSave(): void {
    window.clearTimeout(this.sessionTimer);
    this.sessionTimer = window.setTimeout(() => this.saveSession(), 300);
  }

  private saveSession(): void {
    const tabs = this.tabs
      .map((tab) => ({ url: tab.url || tab.pendingUrl, title: tab.title }))
      .filter((tab) => tab.url || tab.title !== "New tab");
    const activeIndex = this.tabs.findIndex((tab) => tab.id === this.activeId);
    this.store.saveSession(tabs, Math.max(0, activeIndex));
  }

  private toast(message: string, tone: "info" | "warn" | "bad" = "info"): void {
    window.clearTimeout(this.toastTimer);
    this.toastEl.textContent = message;
    this.toastEl.dataset.tone = tone;
    this.toastEl.classList.add("is-visible");
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove("is-visible"), 4200);
  }

  private panic(): void {
    location.replace(this.config.panicUrl || DEFAULTS.panicUrl);
  }

  private closeOverlays(): void {
    this.panel.hidden = true;
    this.modal.hidden = true;
    this.backdrop.hidden = true;
  }

  private openSettings(note?: string): void {
    this.closeOverlays();
    this.modal.hidden = false;
    this.backdrop.hidden = false;
    this.modal.innerHTML = `
      <div class="modal-head">
        <h2>Settings</h2>
        <button class="icon-btn" id="set-close" type="button" aria-label="Close settings">${icon("close")}</button>
      </div>
      ${note ? `<p class="modal-note"></p>` : ""}
      <label class="field">
        <span>Proxy backend</span>
        <input id="set-backend" type="url" placeholder="https://jd.imcrabfr.workers.dev/bare/" spellcheck="false" />
        <small>The Cloudflare Worker address. Each page loads through it.</small>
      </label>
      <div class="field-row">
        <label class="field">
          <span>Search engine</span>
          <select id="set-search"></select>
        </label>
        <label class="field">
          <span>Panic destination</span>
          <input id="set-panic" type="url" spellcheck="false" />
        </label>
      </div>
      <label class="check"><input id="set-cloak" type="checkbox" /> Disguise this tab as Google Classroom</label>
      <label class="check"><input id="set-history" type="checkbox" /> Keep browsing history on this device</label>
      <p class="modal-status" id="set-status"></p>
      <div class="modal-actions">
        <button class="text-btn" id="set-test" type="button">Test backend</button>
        <button class="text-btn danger" id="set-clear" type="button">Clear data</button>
        <span class="grow"></span>
        <button class="btn ghost" id="set-cancel" type="button">Cancel</button>
        <button class="btn primary" id="set-save" type="button">Save</button>
      </div>
    `;
    if (note) {
      const noteEl = this.modal.querySelector<HTMLElement>(".modal-note");
      if (noteEl) noteEl.textContent = note;
    }

    const backendInput = query<HTMLInputElement>(this.modal, "#set-backend");
    const searchSelect = query<HTMLSelectElement>(this.modal, "#set-search");
    const panicInput = query<HTMLInputElement>(this.modal, "#set-panic");
    const cloakInput = query<HTMLInputElement>(this.modal, "#set-cloak");
    const historyInput = query<HTMLInputElement>(this.modal, "#set-history");
    const status = query<HTMLElement>(this.modal, "#set-status");

    for (const [value, label] of Object.entries(SEARCH_LABELS)) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      searchSelect.append(option);
    }
    backendInput.value = this.config.backendUrl;
    searchSelect.value = this.config.search;
    panicInput.value = this.config.panicUrl;
    cloakInput.checked = this.config.cloak;
    historyInput.checked = this.config.saveHistory;

    query<HTMLButtonElement>(this.modal, "#set-close").addEventListener("click", () => this.closeOverlays());
    query<HTMLButtonElement>(this.modal, "#set-cancel").addEventListener("click", () => this.closeOverlays());

    query<HTMLButtonElement>(this.modal, "#set-test").addEventListener("click", () => {
      void (async () => {
        let candidate: string;
        try {
          candidate = normalizeBackend(backendInput.value);
        } catch {
          status.textContent = "That is not a valid address.";
          status.dataset.tone = "bad";
          return;
        }
        if (!candidate) {
          status.textContent = "Enter the Worker URL first.";
          status.dataset.tone = "warn";
          return;
        }
        status.textContent = "Testing…";
        status.dataset.tone = "";
        try {
          const ms = await pingBackend(candidate);
          status.textContent = `Worker answered in ${ms} ms.`;
          status.dataset.tone = "ok";
        } catch {
          status.textContent = "No answer. Check the URL and that the Worker is deployed.";
          status.dataset.tone = "bad";
        }
      })();
    });

    query<HTMLButtonElement>(this.modal, "#set-clear").addEventListener("click", () => {
      if (!window.confirm("Clear history, bookmarks, settings, and proxied cookies on this device?")) return;
      this.store.clearAll();
      try {
        indexedDB.deleteDatabase("__scramjet_controller");
      } catch {
        // IndexedDB can be unavailable.
      }
      void caches?.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key))));
      location.reload();
    });

    query<HTMLButtonElement>(this.modal, "#set-save").addEventListener("click", () => {
      let backend = "";
      try {
        backend = normalizeBackend(backendInput.value);
      } catch {
        status.textContent = "That is not a valid backend URL.";
        status.dataset.tone = "bad";
        return;
      }
      const next: JaxConfig = {
        ...this.config,
        backendUrl: backend,
        search: searchSelect.value as SearchEngine,
        panicUrl: panicInput.value.trim() || DEFAULTS.panicUrl,
        cloak: cloakInput.checked,
        saveHistory: historyInput.checked,
      };
      saveConfig(next);
      this.config = next;
      const resolved = resolveBackend(next);
      const changed = resolved !== this.backend;
      this.backend = resolved;
      this.applyDocumentChrome();
      this.closeOverlays();
      this.toast("Settings saved.");
      if (changed && this.engineReady) {
        location.reload();
        return;
      }
      if (resolved && !this.engineReady) void this.bootEngine();
      else if (!resolved) this.setStatus("warn", "Backend not configured");
      this.sync();
    });
  }

  private openPanel(view: "history" | "bookmarks" = "history"): void {
    this.closeOverlays();
    this.panel.hidden = false;
    this.backdrop.hidden = false;
    this.panel.innerHTML = `
      <div class="panel-head">
        <h2>Activity</h2>
        <button class="icon-btn" id="panel-close" type="button" aria-label="Close panel">${icon("close")}</button>
      </div>
      <div class="panel-tabs">
        <button type="button" data-view="history">History</button>
        <button type="button" data-view="bookmarks">Saved</button>
      </div>
      <div class="panel-list"></div>
      <div class="panel-foot">
        <button class="text-btn danger" id="clear-history" type="button">Clear history</button>
      </div>
    `;
    const list = query<HTMLElement>(this.panel, ".panel-list");
    const clear = query<HTMLButtonElement>(this.panel, "#clear-history");
    query<HTMLButtonElement>(this.panel, "#panel-close").addEventListener("click", () => this.closeOverlays());

    const draw = (which: "history" | "bookmarks"): void => {
      for (const button of this.panel.querySelectorAll<HTMLButtonElement>("[data-view]")) {
        button.classList.toggle("is-active", button.dataset.view === which);
      }
      clear.hidden = which !== "history";
      const items = which === "history" ? this.store.history : this.store.bookmarks;
      list.replaceChildren();
      if (items.length === 0) {
        const empty = document.createElement("p");
        empty.className = "empty";
        empty.textContent = which === "history" ? "Nothing here yet." : "No saved pages yet.";
        list.append(empty);
        return;
      }
      for (const item of items.slice(0, 150)) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "visit";
        const badge = document.createElement("span");
        badge.className = "visit-badge";
        badge.textContent = letterFor(item.url);
        badge.style.background = `hsl(${hueFor(item.url)} 70% 45%)`;
        const body = document.createElement("span");
        body.className = "visit-body";
        const title = document.createElement("span");
        title.className = "visit-title";
        title.textContent = item.title || hostOf(item.url) || item.url;
        const url = document.createElement("span");
        url.className = "visit-url";
        url.textContent = formatUrl(item.url);
        body.append(title, url);
        const time = document.createElement("span");
        time.className = "visit-time";
        time.textContent = timeAgo(item.at);
        row.append(badge, body, time);
        row.addEventListener("click", () => {
          this.closeOverlays();
          const active = this.active;
          if (active) this.loadUrl(active, item.url);
        });
        list.append(row);
      }
    };

    for (const button of this.panel.querySelectorAll<HTMLButtonElement>("[data-view]")) {
      button.addEventListener("click", () => {
        const which = button.dataset.view === "bookmarks" ? "bookmarks" : "history";
        draw(which);
      });
    }
    clear.addEventListener("click", () => {
      if (!window.confirm("Clear browsing history?")) return;
      this.store.clearHistory();
      draw("history");
      this.renderRecent();
    });
    draw(view);
  }

  private bindChrome(): void {
    this.backBtn.addEventListener("click", () => this.goBack());
    this.forwardBtn.addEventListener("click", () => this.goForward());
    this.reloadBtn.addEventListener("click", () => this.reload());
    this.homeBtn.addEventListener("click", () => this.home());
    this.newTabBtn.addEventListener("click", () => this.addTab({ activate: true }));
    this.panicBtn.addEventListener("click", () => this.panic());
    this.menuBtn.addEventListener("click", () => this.openPanel("history"));
    this.statusAction.addEventListener("click", () => this.openSettings());

    this.bookmarkBtn.addEventListener("click", () => {
      const tab = this.active;
      if (!tab?.url) return;
      const added = this.store.toggleBookmark(tab.url, tab.title);
      this.toast(added ? "Saved to bookmarks." : "Removed from bookmarks.");
      this.sync();
    });

    this.omni.addEventListener("focus", () => {
      this.omniFocused = true;
      const tab = this.active;
      this.omni.value = tab?.url ?? "";
      this.omni.select();
    });
    this.omni.addEventListener("blur", () => {
      this.omniFocused = false;
      this.syncOmnibox();
    });
    this.omni.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.navigate(this.omni.value);
        this.omni.blur();
      } else if (event.key === "Escape") {
        this.omni.blur();
      }
    });

    this.searchForm.addEventListener("submit", (event) => {
      event.preventDefault();
      this.navigate(this.searchInput.value);
      this.searchInput.value = "";
    });

    this.backdrop.addEventListener("click", () => this.closeOverlays());

    document.addEventListener("keydown", (event) => {
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.shiftKey && event.key.toLowerCase() === "x") {
        event.preventDefault();
        this.panic();
        return;
      }
      if (mod && event.key.toLowerCase() === "t") {
        event.preventDefault();
        this.addTab({ activate: true });
        return;
      }
      if (mod && event.key.toLowerCase() === "l") {
        event.preventDefault();
        this.omni.focus();
        this.omni.select();
        return;
      }
      if (mod && event.key.toLowerCase() === "k") {
        event.preventDefault();
        this.omni.focus();
        this.omni.select();
        return;
      }
      if (event.key === "Escape") {
        this.closeOverlays();
      }
      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        this.goBack();
      }
      if (event.altKey && event.key === "ArrowRight") {
        event.preventDefault();
        this.goForward();
      }
    });

    window.addEventListener("beforeunload", () => this.saveSession());
  }
}

new App().boot();
