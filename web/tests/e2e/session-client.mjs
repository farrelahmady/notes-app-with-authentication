import { createHash } from "node:crypto";

export const SESSION_COOKIE_NAME = "session";
export const DEFAULT_CLIENT_TIMEOUT_MS = 20_000;

function trimTrailingSlash(value) {
  return String(value).replace(/\/+$/, "");
}

function parseSetCookieHeader(header) {
  if (typeof header !== "string" || header.length === 0) {
    return null;
  }
  const [nameValue, ...attributes] = header.split(";");
  const separator = nameValue.indexOf("=");
  if (separator <= 0) {
    return null;
  }
  const name = nameValue.slice(0, separator).trim();
  const value = nameValue.slice(separator + 1).trim();
  if (name.length === 0) {
    return null;
  }

  let maxAge = null;
  let expires = null;
  for (const attribute of attributes) {
    const eq = attribute.indexOf("=");
    const key = (eq === -1 ? attribute : attribute.slice(0, eq))
      .trim()
      .toLowerCase();
    const rawValue = eq === -1 ? "" : attribute.slice(eq + 1).trim();
    if (key === "max-age") {
      const parsed = Number.parseInt(rawValue, 10);
      if (Number.isFinite(parsed)) {
        maxAge = parsed;
      }
    } else if (key === "expires") {
      const parsed = new Date(rawValue);
      if (!Number.isNaN(parsed.getTime())) {
        expires = parsed;
      }
    }
  }

  const expired =
    (maxAge !== null && maxAge <= 0) ||
    (expires !== null && expires.getTime() <= Date.now()) ||
    value.length === 0;

  return { name, value, expired };
}

function readSetCookieHeaders(headers) {
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const combined = headers.get("set-cookie");
  if (!combined) {
    return [];
  }
  return combined.split(/,(?=\s*[^;,=\s]+=)/);
}

function parseJsonSafely(bodyText) {
  if (typeof bodyText !== "string" || bodyText.trim().length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(bodyText);
  } catch {
    return undefined;
  }
}

/**
 * Browser-context test double for the real Next.js origin. Each instance owns
 * an isolated in-memory cookie jar (no shared process-level cookie state), sends
 * requests with credentials: "include" and cache: "no-store", never follows
 * redirects automatically, and captures/removes cookies from Set-Cookie.
 * Sensitive values (passwords, cookie values, tokens) are never included in
 * thrown error messages.
 */
export class SessionClient {
  constructor({
    webBaseUrl,
    apiBaseUrl = null,
    label = "session-client",
    fetchImpl = globalThis.fetch,
  }) {
    if (typeof webBaseUrl !== "string" || webBaseUrl.trim().length === 0) {
      throw new Error("webBaseUrl wajib diisi untuk SessionClient");
    }
    if (typeof apiBaseUrl !== "string" || apiBaseUrl.trim().length === 0) {
      throw new Error("apiBaseUrl wajib diisi untuk SessionClient");
    }
    if (typeof fetchImpl !== "function") {
      throw new Error("fetch tidak tersedia untuk SessionClient");
    }
    this.webBaseUrl = trimTrailingSlash(webBaseUrl);
    this.apiBaseUrl = trimTrailingSlash(apiBaseUrl);
    this.label = label;
    this.fetchImpl = fetchImpl;
    this.cookies = new Map();
  }

  cookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  getCookie(name) {
    const value = this.cookies.get(name);
    return value === undefined ? null : { name, value };
  }

  hasSessionCookie() {
    return this.cookies.has(SESSION_COOKIE_NAME);
  }

  cookieNames() {
    return Array.from(this.cookies.keys());
  }

  /**
   * Returns the current opaque session cookie for replay assertions. The
   * returned value must not be logged or written to diagnostics.
   */
  captureSessionCookie() {
    const value = this.cookies.get(SESSION_COOKIE_NAME);
    if (typeof value !== "string" || value.length === 0) {
      throw new Error(`${this.label}: cookie sesi tidak tersedia`);
    }
    return {
      name: SESSION_COOKIE_NAME,
      value,
      header: `${SESSION_COOKIE_NAME}=${value}`,
    };
  }

  clearCookies() {
    this.cookies.clear();
  }

  storeSetCookies(headers) {
    for (const rawHeader of readSetCookieHeaders(headers)) {
      const parsed = parseSetCookieHeader(rawHeader);
      if (!parsed) {
        continue;
      }
      if (parsed.expired) {
        this.cookies.delete(parsed.name);
      } else {
        this.cookies.set(parsed.name, parsed.value);
      }
    }
  }

  async perform(baseUrl, path, options = {}) {
    if (typeof path !== "string" || !path.startsWith("/")) {
      throw new Error(`${this.label}: path request tidak valid`);
    }
    if (path.startsWith("//") || path.includes("\\")) {
      throw new Error(`${this.label}: path request tidak aman`);
    }

    const method = (
      options.method ?? (options.body !== undefined ? "POST" : "GET")
    ).toUpperCase();
    const useJar = options.useJar !== false;
    const headers = new Headers(options.headers);

    let serializedBody;
    if (options.body !== undefined) {
      if (typeof options.body === "string") {
        serializedBody = options.body;
      } else {
        serializedBody = JSON.stringify(options.body);
        if (!headers.has("Content-Type")) {
          headers.set("Content-Type", "application/json");
        }
      }
      if (!headers.has("Accept")) {
        headers.set("Accept", "application/json");
      }
    } else if (!headers.has("Accept")) {
      headers.set(
        "Accept",
        path.includes("/api/v1/") ? "application/json" : "text/html,application/xhtml+xml",
      );
    }

    const cookieHeader =
      options.cookieHeader !== undefined
        ? options.cookieHeader
        : useJar
          ? this.cookieHeader()
          : "";
    if (typeof cookieHeader === "string" && cookieHeader.length > 0) {
      headers.set("Cookie", cookieHeader);
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_CLIENT_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const url = `${baseUrl}${path}`;

    let response;
    let bodyText;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: serializedBody,
        credentials: "include",
        cache: "no-store",
        redirect: "manual",
        signal: controller.signal,
      });
      bodyText = await response.text();
    } catch (error) {
      const reason = error?.name === "AbortError" ? "timeout" : "network";
      throw new Error(`${this.label}: ${method} ${path} gagal (${reason})`);
    } finally {
      clearTimeout(timer);
    }

    if (useJar) {
      this.storeSetCookies(response.headers);
    }

    return {
      status: response.status,
      ok: response.ok,
      headers: response.headers,
      body: bodyText,
      json: parseJsonSafely(bodyText),
      url,
      method,
    };
  }

  /** Same-origin request to the Next.js app (UI routes and /api/v1 proxy). */
  request(path, options = {}) {
    return this.perform(this.webBaseUrl, path, options);
  }

  /** Direct request to the chi-golang API origin using this client's jar. */
  requestApi(path, options = {}) {
    return this.perform(this.apiBaseUrl, path, options);
  }

  /** GET a rendered Next.js UI route (HTML or redirect). */
  requestUi(path, options = {}) {
    return this.perform(this.webBaseUrl, path, {
      ...options,
      method: options.method ?? "GET",
      headers: {
        Accept: "text/html,application/xhtml+xml",
        ...(options.headers ?? {}),
      },
    });
  }

  register(email, password) {
    return this.request("/api/v1/auth/register", {
      method: "POST",
      body: { email, password },
    });
  }

  login(email, password) {
    return this.request("/api/v1/auth/login", {
      method: "POST",
      body: { email, password },
    });
  }

  logout() {
    return this.request("/api/v1/auth/logout", { method: "POST" });
  }

  me() {
    return this.request("/api/v1/auth/me", { method: "GET" });
  }

  listNotes(options = {}) {
    const q = typeof options.q === "string" ? options.q.trim() : "";
    const query = q.length > 0 ? `?q=${encodeURIComponent(q)}` : "";
    return this.request(`/api/v1/notes${query}`, { method: "GET" });
  }

  createNote(note) {
    return this.request("/api/v1/notes", {
      method: "POST",
      body: { title: note.title, content: note.content },
    });
  }

  getNote(noteId) {
    return this.request(`/api/v1/notes/${encodeURIComponent(String(noteId))}`, {
      method: "GET",
    });
  }

  updateNote(noteId, note, method = "PUT") {
    return this.request(`/api/v1/notes/${encodeURIComponent(String(noteId))}`, {
      method,
      body: { title: note.title, content: note.content },
    });
  }

  deleteNote(noteId) {
    return this.request(`/api/v1/notes/${encodeURIComponent(String(noteId))}`, {
      method: "DELETE",
    });
  }
}

export function createSessionClient(options) {
  return new SessionClient(options);
}

/**
 * Builds the same Cookie header a browser would send for a captured session
 * cookie, useful for explicit replay against direct API or UI routes.
 */
export function cookieHeaderFromCapture(capture) {
  if (
    !capture ||
    typeof capture.name !== "string" ||
    typeof capture.value !== "string"
  ) {
    throw new Error("capture cookie sesi tidak valid");
  }
  return `${capture.name}=${capture.value}`;
}

export function sha256Hex(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex");
}
