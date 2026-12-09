export interface Visit {
  url: string;
  title: string;
  at: number;
}

export interface SessionTab {
  url: string;
  title: string;
}

export interface Session {
  tabs: SessionTab[];
  active: number;
}

const HISTORY_KEY = "jax.history.v1";
const BOOKMARKS_KEY = "jax.bookmarks.v1";
const SESSION_KEY = "jax.session.v1";
const HISTORY_LIMIT = 400;
const BOOKMARK_LIMIT = 100;
const DEDUPE_MS = 30_000;

function readArray(key: string): Visit[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is Visit =>
          !!item &&
          typeof item === "object" &&
          typeof (item as Visit).url === "string" &&
          typeof (item as Visit).at === "number",
      )
      .map((item) => ({
        url: item.url,
        title: typeof item.title === "string" ? item.title : "",
        at: item.at,
      }));
  } catch {
    return [];
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota and private-mode failures.
  }
}

export class Store {
  history: Visit[];
  bookmarks: Visit[];

  constructor() {
    this.history = readArray(HISTORY_KEY).slice(0, HISTORY_LIMIT);
    this.bookmarks = readArray(BOOKMARKS_KEY).slice(0, BOOKMARK_LIMIT);
  }

  addVisit(url: string, title: string): void {
    if (!/^https?:/i.test(url)) return;
    const now = Date.now();
    const last = this.history[0];
    if (last && last.url === url && now - last.at < DEDUPE_MS) {
      last.at = now;
      if (title) last.title = title;
      write(HISTORY_KEY, this.history);
      return;
    }
    this.history.unshift({ url, title, at: now });
    this.history = this.history.slice(0, HISTORY_LIMIT);
    write(HISTORY_KEY, this.history);
  }

  updateTitle(url: string, title: string): void {
    if (!title) return;
    let changed = false;
    for (const item of this.history) {
      if (item.url === url && item.title !== title) {
        item.title = title;
        changed = true;
      }
    }
    if (changed) write(HISTORY_KEY, this.history);
  }

  isBookmarked(url: string): boolean {
    return this.bookmarks.some((item) => item.url === url);
  }

  toggleBookmark(url: string, title: string): boolean {
    if (!url) return false;
    const index = this.bookmarks.findIndex((item) => item.url === url);
    if (index >= 0) {
      this.bookmarks.splice(index, 1);
      write(BOOKMARKS_KEY, this.bookmarks);
      return false;
    }
    this.bookmarks.unshift({ url, title, at: Date.now() });
    this.bookmarks = this.bookmarks.slice(0, BOOKMARK_LIMIT);
    write(BOOKMARKS_KEY, this.bookmarks);
    return true;
  }

  clearHistory(): void {
    this.history = [];
    write(HISTORY_KEY, this.history);
  }

  saveSession(tabs: SessionTab[], activeIndex: number): void {
    const session: Session = { tabs: tabs.slice(0, 20), active: activeIndex };
    write(SESSION_KEY, session);
  }

  readSession(): Session | null {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<Session>;
      if (!Array.isArray(parsed.tabs)) return null;
      const tabs = parsed.tabs
        .filter(
          (tab): tab is SessionTab =>
            !!tab && typeof tab === "object" && typeof (tab as SessionTab).url === "string",
        )
        .map((tab) => ({
          url: tab.url,
          title: typeof tab.title === "string" ? tab.title : "",
        }))
        .slice(0, 20);
      if (tabs.length === 0) return null;
      const active =
        typeof parsed.active === "number" && parsed.active >= 0 && parsed.active < tabs.length
          ? parsed.active
          : 0;
      return { tabs, active };
    } catch {
      return null;
    }
  }

  clearAll(): void {
    try {
      localStorage.removeItem(HISTORY_KEY);
      localStorage.removeItem(BOOKMARKS_KEY);
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem("jax.settings.v1");
    } catch {
      // Ignore.
    }
    this.history = [];
    this.bookmarks = [];
  }
}
