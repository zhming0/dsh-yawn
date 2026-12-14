/**
 * Replaces dsh's launch-token login with a passcode the operator sets at
 * deployment time.
 *
 * dsh 0.2.3 authenticates through a `ConnectionAuthentication` provider, so
 * this row no longer hooks dsh's token exchange. It owns the browser cookie
 * itself (see `auth-core.ts`), registers a provider that accepts it, and
 * disables the stock `authentication-token` row through the image's overlay.
 * A logged-out browser is sent to `/login`; a correct passcode mints the
 * cookie and redirects to the app.
 *
 * The passcode comes from `DSH_YAWN_PASSCODE`. It is compared by digest in
 * constant time and failed attempts are rate-limited per peer address: after
 * ten failures in fifteen minutes the address is refused until the window
 * closes, even when the passcode it sends is right. The image entrypoint
 * mounts the row only when that variable holds at least eight characters,
 * and validates it before dsh starts: dsh treats a row that fails to activate
 * as a warning and keeps serving, so the image cannot rely on this module's
 * constructor to stop a half-configured boot.
 *
 * @module @zhming0/dsh-yawn/passcode-auth
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Context } from "@deepseek-ai/cordis";

import {
  AuthCookies,
  LOGIN_PATH,
  LOGOUT_PATH,
  header,
  installAuthCore,
  installHealth,
  installLoginRoute,
  installLogout,
  isAuthenticated,
  loadSigningKey,
  redirect,
  secureRequest,
  sendHtml,
  sendText,
  type AuthConfig,
} from "./auth-core.js";

export { LOGIN_PATH, LOGOUT_PATH };

/** The deployment-provided passcode. */
export const PASSCODE_ENV = "DSH_YAWN_PASSCODE";

const MIN_PASSCODE_LENGTH = 8;
const MAX_ATTEMPTS = 10;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED_PEERS = 1024;
const MAX_FORM_BYTES = 4096;

export const name = "sandbox-passcode-auth";
export const inject = ["webServer", "connection", "connection.authentication"];

export interface PasscodeAuthConfig extends AuthConfig {
  /** Overrides the environment variable. Tests use this. */
  passcode?: string;
}

/** SHA-256 makes the comparison independent of the passcode's length. */
function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function passcodeMatches(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected));
}

function isForm(request: IncomingMessage): boolean {
  return header(request, "content-type").startsWith(
    "application/x-www-form-urlencoded",
  );
}

/** Read the one-field login form; bounded so a large body cannot grow memory. */
async function readForm(request: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as Uint8Array | string);
    size += buffer.length;
    if (size > MAX_FORM_BYTES) {
      throw new RangeError("form body too large");
    }
    chunks.push(buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

/** One fixed-window budget per peer address. */
class Attempts {
  private readonly peers = new Map<
    string,
    { count: number; resetAt: number }
  >();

  /** Count one failure; returns the seconds to wait, or 0 when allowed. */
  fail(peer: string, now = Date.now()): number {
    this.prune(now);
    const previous = this.peers.get(peer);
    const entry =
      previous !== undefined && previous.resetAt > now
        ? { count: previous.count + 1, resetAt: previous.resetAt }
        : { count: 1, resetAt: now + ATTEMPT_WINDOW_MS };
    this.peers.set(peer, entry);
    return entry.count >= MAX_ATTEMPTS
      ? Math.ceil((entry.resetAt - now) / 1000)
      : 0;
  }

  clear(peer: string): void {
    this.peers.delete(peer);
  }

  /** Seconds the peer must wait before its next attempt, or 0 when allowed. */
  blocked(peer: string, now = Date.now()): number {
    const entry = this.peers.get(peer);
    if (
      entry === undefined ||
      entry.resetAt <= now ||
      entry.count < MAX_ATTEMPTS
    ) {
      return 0;
    }
    return Math.ceil((entry.resetAt - now) / 1000);
  }

  private prune(now: number): void {
    if (this.peers.size < MAX_TRACKED_PEERS) {
      return;
    }
    for (const [peer, entry] of this.peers) {
      if (entry.resetAt <= now) {
        this.peers.delete(peer);
      }
    }
    // All budgets are live: drop the oldest peer so a spoofed source cannot
    // grow this map without bound.
    if (this.peers.size >= MAX_TRACKED_PEERS) {
      const oldest = this.peers.keys().next().value;
      if (oldest !== undefined) {
        this.peers.delete(oldest);
      }
    }
  }
}

function peerOf(request: IncomingMessage): string {
  return request.socket?.remoteAddress ?? "unknown";
}

function loginPage(error: string | undefined): string {
  const message = error === undefined ? "" : `<p role="alert">${error}</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; }
  main { width: min(22rem, calc(100vw - 3rem)); }
  h1 { font-size: 1.25rem; margin: 0 0 1.5rem; }
  label { display: block; margin-bottom: 1rem; }
  input { box-sizing: border-box; width: 100%; margin-top: .25rem; padding: .6rem; font: inherit; }
  button { padding: .6rem 1rem; font: inherit; }
  p[role="alert"] { color: #b3261e; margin: 0 0 1rem; }
</style>
</head>
<body>
<main>
<h1>DeepSeek Harness</h1>
${message}
<form method="post" action="${LOGIN_PATH}">
  <label>Passcode
    <input type="password" name="passcode" autocomplete="current-password" required autofocus>
  </label>
  <button type="submit">Sign in</button>
</form>
</main>
</body>
</html>
`;
}

function handleLogin(
  ctx: Context,
  cookies: AuthCookies,
  passcode: string,
  attempts: Attempts,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> | void {
  if (isAuthenticated(ctx, request)) {
    redirect(response, "/");
    return;
  }
  if (request.method === "GET" || request.method === "HEAD") {
    const body = loginPage(undefined);
    sendHtml(response, 200, request.method === "HEAD" ? "" : body);
    return;
  }
  if (request.method !== "POST") {
    sendText(response, 405, "method not allowed\n", {
      allow: "GET, HEAD, POST",
    });
    return;
  }
  if (!isForm(request)) {
    sendText(response, 415, "expected a form submission\n");
    return;
  }
  return readForm(request)
    .then((form) => {
      const peer = peerOf(request);
      // The budget is spent before the passcode is compared, so an address
      // that is over it cannot keep guessing and cannot sign in with a guess
      // that happens to be right.
      const blocked = attempts.blocked(peer);
      if (blocked > 0) {
        sendText(response, 429, "too many attempts\n", {
          "retry-after": String(blocked),
        });
        return;
      }
      const given = form.get("passcode") ?? "";
      if (!passcodeMatches(given, passcode)) {
        const wait = attempts.fail(peer);
        if (wait > 0) {
          sendText(response, 429, "too many attempts\n", {
            "retry-after": String(wait),
          });
          return;
        }
        sendHtml(response, 401, loginPage("Wrong passcode."));
        return;
      }
      attempts.clear(peer);
      redirect(response, "/", {
        "set-cookie": cookies.mint(secureRequest(ctx, request)),
      });
    })
    .catch((error: unknown) => {
      if (error instanceof RangeError) {
        sendText(response, 413, "form body too large\n");
        return;
      }
      ctx.logger.warn(
        `${name}: sign-in failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      sendText(response, 500, "sign-in failed\n");
    });
}

/**
 * Put the passcode in front of the app and keep our signed cookie as the only
 * browser session.
 */
export async function apply(
  ctx: Context,
  config?: PasscodeAuthConfig,
): Promise<void> {
  const passcode = config?.passcode ?? process.env[PASSCODE_ENV] ?? "";
  if (passcode.length < MIN_PASSCODE_LENGTH) {
    throw new Error(
      `${PASSCODE_ENV} must be set to at least ${String(MIN_PASSCODE_LENGTH)} characters`,
    );
  }
  const cookies = new AuthCookies(
    await loadSigningKey(ctx, config?.signingKey),
    config?.cookieMaxAgeDays,
  );
  const attempts = new Attempts();

  installAuthCore(ctx, { cookies });
  installHealth(ctx);
  installLoginRoute(ctx, (request, response) =>
    handleLogin(ctx, cookies, passcode, attempts, request, response),
  );
  installLogout(ctx, cookies);
}
