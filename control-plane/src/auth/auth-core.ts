/**
 * Shared authentication plumbing for the passcode and OIDC sign-in rows.
 *
 * dsh 0.2.3 replaces the old `connection.authorizeIndex` hook with a
 * `ConnectionAuthentication` provider registry and makes every route require
 * authentication by default. This module therefore owns the whole front door:
 *
 * - one signed browser cookie, verified synchronously by a provider that
 *   returns a single owner Peer;
 * - a `webserver/request` listener that redirects a logged-out page request to
 *   `/login` before route admission (the stock token provider is disabled by
 *   the sign-in overlays);
 * - the public `/login`, `/logout`, and `/healthz` route helpers, which must
 *   be explicitly anonymous now that routes default to required;
 * - the cross-site navigation bridge, using `connection.admit()` instead of
 *   the removed `connection.requestRejection()`.
 *
 * The cookie signing key lives beside the profile in `$DSH_HOME`, so a host
 * restart does not sign every user out. Losing that file (or deleting it) is
 * the equivalent of rotating the key: existing cookies stop verifying.
 *
 * @module @zhming0/dsh-yawn/auth-core
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Context } from "@deepseek-ai/cordis";
import type {
  ConnectionTrustRequest,
  PeerAdmission,
} from "@deepseek-ai/dsh-client-connection";
import type {} from "@deepseek-ai/dsh-host-webserver";

/** The sign-in form and its POST target. */
export const LOGIN_PATH = "/login";
/** Clears the browser cookie and returns to the login form. */
export const LOGOUT_PATH = "/logout";
/** Side-effect-free readiness route for Kubernetes and operators. */
export const HEALTH_PATH = "/healthz";
/** Browser cookie carrying this deployment's session. */
export const COOKIE_NAME = "dsh-yawn-auth";
/** Environment override for the cookie signing key, in hex. Tests use it. */
export const SIGNING_KEY_ENV = "DSH_YAWN_AUTH_KEY";

const DEFAULT_COOKIE_DAYS = 30;
const KEY_BYTES = 32;
const KEY_FILE = ".yawn-auth-key";

/** Authentication settings both sign-in rows accept. */
export interface AuthConfig {
  /** Hex-encoded signing key. Omitted values load or create `$DSH_HOME/.yawn-auth-key`. */
  signingKey?: string;
  /** Absolute browser cookie lifetime in days. Defaults to 30. */
  cookieMaxAgeDays?: number;
}

/** A single request header as text, whether node:http or Fetch shaped. */
export function header(request: IncomingMessage, name: string): string {
  const value: unknown = request.headers[name];
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === "string" ? first : "";
  }
  return "";
}

/** Whether the request is dsh's launch-token login URL. */
export function hasLaunchToken(request: IncomingMessage): boolean {
  try {
    return new URL(request.url ?? "/", "http://dsh.invalid").searchParams.has(
      "token",
    );
  } catch {
    return false;
  }
}

function securityHeaders(contentType: string): Record<string, string> {
  return {
    "content-type": contentType,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    // Do not send `Referrer-Policy: no-referrer` here. Chrome submits a form
    // from such a page with `Origin: null`, and dsh's Host/Origin fence
    // rejects that before this row sees the credential. Redirects still carry
    // no-referrer, which is where the URL could leak a token.
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  };
}

export function sendHtml(
  response: ServerResponse,
  status: number,
  body: string,
  extra: Record<string, string> = {},
): void {
  response.writeHead(status, {
    ...securityHeaders("text/html; charset=utf-8"),
    ...extra,
  });
  response.end(body);
}

export function sendText(
  response: ServerResponse,
  status: number,
  body: string,
  extra: Record<string, string> = {},
): void {
  response.writeHead(status, {
    ...securityHeaders("text/plain; charset=utf-8"),
    ...extra,
  });
  response.end(body);
}

export function redirect(
  response: ServerResponse,
  location: string,
  extra: Record<string, string> = {},
): void {
  response.writeHead(303, {
    location,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    ...extra,
  });
  response.end();
}

/**
 * The cookie this deployment uses for browser sessions. Verification is
 * synchronous because `AuthenticationProvider.authenticate` is synchronous.
 */
export class AuthCookies {
  private readonly key: Buffer;
  private readonly maxAgeSeconds: number;

  constructor(key: Buffer, maxAgeDays = DEFAULT_COOKIE_DAYS) {
    if (key.length < KEY_BYTES) {
      throw new Error("auth: signing key must be at least 32 bytes");
    }
    this.key = key;
    this.maxAgeSeconds = Math.max(1, Math.floor(maxAgeDays * 24 * 60 * 60));
  }

  /** One `Set-Cookie` value carrying a fresh signed session. */
  mint(secure: boolean): string {
    const id = randomBytes(24).toString("base64url");
    const expires = Math.floor(Date.now() / 1000) + this.maxAgeSeconds;
    const signature = this.sign(`${id}.${expires}`);
    return `${COOKIE_NAME}=${id}.${expires}.${signature}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${this.maxAgeSeconds}${secure ? "; Secure" : ""}`;
  }

  /** Whether the request carries a well-formed, unexpired, signed cookie. */
  verify(
    headers: ConnectionTrustRequest["headers"],
    now = Date.now(),
  ): boolean {
    const cookie = cookieValue(headers, COOKIE_NAME);
    if (cookie === undefined) {
      return false;
    }
    const parts = cookie.split(".");
    if (parts.length !== 3) {
      return false;
    }
    const [id, rawExpires, signature] = parts as [string, string, string];
    if (id === "" || rawExpires === "" || signature === "") {
      return false;
    }
    const expires = Number(rawExpires);
    if (!Number.isFinite(expires) || expires <= Math.floor(now / 1000)) {
      return false;
    }
    const expected = Buffer.from(this.sign(`${id}.${rawExpires}`), "utf8");
    const given = Buffer.from(signature, "utf8");
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  /** One `Set-Cookie` value that expires the browser's session. */
  clear(secure: boolean): string {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure ? "; Secure" : ""}`;
  }

  private sign(payload: string): string {
    return createHmac("sha256", this.key).update(payload).digest("base64url");
  }
}

function cookieValue(
  headers: ConnectionTrustRequest["headers"],
  name: string,
): string | undefined {
  const raw =
    headers instanceof Headers
      ? headers.get("cookie")
      : typeof headers["cookie"] === "string"
        ? headers["cookie"]
        : undefined;
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  for (const entry of raw.split(";")) {
    const [key, ...rest] = entry.trim().split("=");
    if (key === name) {
      return rest.join("=");
    }
  }
  return undefined;
}

function decodeKey(value: string): Buffer | undefined {
  const text = value.trim();
  if (!/^[0-9a-fA-F]+$/.test(text) || text.length % 2 !== 0) {
    return undefined;
  }
  const key = Buffer.from(text, "hex");
  return key.length >= KEY_BYTES ? key : undefined;
}

/**
 * Load the cookie signing key: an explicit config value first, then
 * `$DSH_HOME/.yawn-auth-key`. A missing key is created; an unreadable or
 * malformed file is replaced with a warning rather than locking the host out.
 */
export async function loadSigningKey(
  ctx: Context,
  provided?: string,
): Promise<Buffer> {
  const explicit = provided ?? process.env[SIGNING_KEY_ENV];
  if (explicit !== undefined && explicit !== "") {
    const key = decodeKey(explicit);
    if (key === undefined) {
      throw new Error(`${SIGNING_KEY_ENV} must be at least 32 bytes of hex`);
    }
    return key;
  }
  const home = process.env.DSH_HOME ?? join(homedir(), ".dsh");
  const path = join(home, KEY_FILE);
  try {
    const key = decodeKey(await readFile(path, "utf8"));
    if (key !== undefined) {
      return key;
    }
    ctx.logger.warn(
      `auth: ${path} does not hold a valid key; replacing it and signing every browser out`,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      ctx.logger.warn(
        `auth: could not read ${path}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const key = randomBytes(KEY_BYTES);
  try {
    await mkdir(home, { recursive: true });
    await writeFile(path, `${key.toString("hex")}\n`, { mode: 0o600 });
  } catch (error) {
    ctx.logger.warn(
      `auth: could not write ${path}; sessions will not survive a restart: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return key;
}

/** Whether this response may carry the Secure cookie attribute. */
export function secureRequest(ctx: Context, request: IncomingMessage): boolean {
  if (ctx.webServer.protocol === "https:") {
    return true;
  }
  return (
    header(request, "x-forwarded-proto").split(",")[0]?.trim().toLowerCase() ===
    "https"
  );
}

/** One source-policy and credential check for a route handler. */
export function isAuthenticated(
  ctx: Context,
  request: IncomingMessage,
): boolean {
  return "peer" in admission(ctx, request);
}

/** Whether dsh's Host/Origin fence accepts this request's authority. */
export function isTrustedHost(ctx: Context, request: IncomingMessage): boolean {
  const result = admission(ctx, request, true);
  return !("rejection" in result) || result.rejection !== 403;
}

function admission(
  ctx: Context,
  request: IncomingMessage,
  stripCrossSite = false,
): PeerAdmission {
  const headers = { ...request.headers };
  if (stripCrossSite) {
    delete headers["sec-fetch-site"];
  }
  try {
    return ctx.connection.admit({
      headers,
      ...(request.method === undefined ? {} : { method: request.method }),
      ...(request.url === undefined ? {} : { url: request.url }),
      ...(request.socket === undefined ? {} : { socket: request.socket }),
    });
  } catch (error) {
    ctx.logger.warn(
      `auth: admission failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { rejection: 503 };
  }
}

/** A cross-site top-level navigation the browser will follow with a cookie. */
function isCrossSiteNavigation(request: IncomingMessage): boolean {
  return (
    header(request, "sec-fetch-site") === "cross-site" &&
    header(request, "sec-fetch-mode") === "navigate"
  );
}

/** Escape the characters that end an HTML text node or a quoted attribute. */
function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * A link from another site arrives as a cross-site navigation. dsh's fence
 * refuses it with 403, and a SameSite=Strict cookie is not sent, so a signed-in
 * user looks signed out. Answer with a page that opens the same path and query
 * again from this site: that request is same-origin, carries the cookie, and
 * passes every normal check. The fragment never reaches the server.
 */
function reopenCrossSiteNavigation(
  ctx: Context,
  request: IncomingMessage,
  response: ServerResponse,
): boolean {
  if (request.method !== "GET" || !isCrossSiteNavigation(request)) {
    return false;
  }
  if (!isTrustedHost(ctx, request)) {
    return false;
  }
  let target: string;
  try {
    const url = new URL(request.url ?? "/", "http://dsh.invalid");
    target = `${url.pathname}${url.search}`;
  } catch {
    return false;
  }
  // A path starting with `//` would name another host.
  if (target.startsWith("//")) {
    return false;
  }
  const href = escapeHtml(target);
  sendHtml(
    response,
    200,
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>DeepSeek Harness</title>
<meta http-equiv="refresh" content="0;url=${href}">
</head>
<body>
<p><a href="${href}">Continue to DeepSeek Harness</a></p>
</body>
</html>
`,
  );
  return true;
}

/** One callback the gate handles before route admission. */
export interface AuthCallback {
  /** Absolute pathname the identity provider or authorization server returns to. */
  readonly path: string;
  /** Handle one already host-checked callback request. */
  handle(request: IncomingMessage, response: ServerResponse): Promise<void>;
}

/** What one sign-in row hands to {@link installAuthCore}. */
export interface AuthCoreOptions {
  readonly cookies: AuthCookies;
  /** The sign-in route to serve instead of dsh's 401 page. */
  readonly loginPath?: string;
  /** An OIDC-style callback handled before route admission. */
  readonly callback?: AuthCallback;
}

/**
 * Install the cookie provider, the page-request gate, and the cross-site
 * bridge. Disposing the row withdraws all of them and disposes the Peer.
 */
export function installAuthCore(ctx: Context, options: AuthCoreOptions): void {
  const { cookies } = options;
  const loginPath = options.loginPath ?? LOGIN_PATH;

  ctx.effect(() => {
    const peer = ctx.connection.createPeer({ principal: { kind: "owner" } });
    const unregister = ctx.connection.authentication.register({
      authenticate(request) {
        return cookies.verify(request.headers) ? peer : undefined;
      },
    });
    return async () => {
      await unregister();
      await peer.dispose();
    };
  }, "auth: cookie provider");

  ctx.effect(
    () =>
      ctx.on("webserver/request", async (request, response, next) => {
        let url: URL;
        try {
          url = new URL(request.url ?? "/", "http://dsh.invalid");
        } catch {
          await next();
          return;
        }
        if (
          options.callback !== undefined &&
          url.pathname === options.callback.path
        ) {
          if (request.method !== "GET" && request.method !== "HEAD") {
            sendText(response, 405, "method not allowed\n", {
              allow: "GET, HEAD",
            });
            return;
          }
          if (!isTrustedHost(ctx, request)) {
            sendText(response, 403, "forbidden\n");
            return;
          }
          await options.callback.handle(request, response);
          return;
        }
        if (url.pathname === loginPath && isCrossSiteNavigation(request)) {
          if (reopenCrossSiteNavigation(ctx, request, response)) {
            return;
          }
          sendText(response, 403, "forbidden\n");
          return;
        }
        if (url.pathname !== "/") {
          await next();
          return;
        }
        // The launch token is not a credential for this deployment. Refuse it
        // before Connection can hand it to any other provider.
        if (hasLaunchToken(request)) {
          redirect(response, loginPath);
          return;
        }
        if (request.method !== "GET" && request.method !== "HEAD") {
          await next();
          return;
        }
        const result = admission(ctx, request);
        if ("peer" in result) {
          await next();
          return;
        }
        if (result.rejection === 403) {
          if (reopenCrossSiteNavigation(ctx, request, response)) {
            return;
          }
          sendText(response, 403, "forbidden\n");
          return;
        }
        if (result.rejection === 503) {
          sendText(response, 503, "sign-in is unavailable\n");
          return;
        }
        redirect(response, loginPath);
      }),
    "auth: page gate",
  );
}

/** Register the sign-in page itself; the route must stay public. */
export function installLoginRoute(
  ctx: Context,
  loginPath: string,
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => Promise<void> | void,
): void {
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: "exact",
        path: loginPath,
        auth: "anonymous",
        handler,
      }),
    `auth: ${loginPath} route`,
  );
}

/** Register the side-effect-free readiness route. */
export function installHealth(
  ctx: Context,
  healthy: () => boolean = () => true,
): void {
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: "exact",
        path: HEALTH_PATH,
        auth: "anonymous",
        handler: (_request, response) => {
          const ready = healthy();
          sendText(
            response,
            ready ? 200 : 503,
            ready ? "ok\n" : "sign-in configuration invalid\n",
          );
        },
      }),
    "auth: health route",
  );
}

/** Clear the browser cookie and return to the login form. */
export function installLogout(
  ctx: Context,
  loginPath: string,
  cookies: AuthCookies,
): void {
  // Tell the client bundle where the logout route is. The row is mounted only
  // when a sign-in mode is configured, so a checkout profile shows no action.
  ctx.effect(
    () =>
      ctx.on("webserver/index-inject", (table) => {
        table.push({
          kind: "global",
          name: "__DSH_YAWN_AUTH__",
          value: { logoutPath: LOGOUT_PATH },
        });
      }),
    "auth: logout index injection",
  );
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: "exact",
        path: LOGOUT_PATH,
        auth: "anonymous",
        handler: (request, response) => {
          if (request.method !== "GET" && request.method !== "HEAD") {
            sendText(response, 405, "method not allowed\n", {
              allow: "GET, HEAD",
            });
            return;
          }
          // Logging out is idempotent: clearing an absent cookie is harmless,
          // and refusing here would leave a broken cookie stuck in the browser.
          redirect(response, loginPath, {
            "set-cookie": cookies.clear(secureRequest(ctx, request)),
          });
        },
      }),
    "auth: logout route",
  );
}
