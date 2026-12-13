import { describe, expect, it } from "vitest";

import * as passcodeAuth from "../../src/auth/passcode-auth.js";
import {
  LOGIN_PATH,
  LOGOUT_PATH,
  PASSCODE_ENV,
} from "../../src/auth/passcode-auth.js";
import { HEALTH_PATH } from "../../src/auth/auth-core.js";
import { cookiePair, mount, request, type Mounted } from "./harness.js";

const PASSCODE = "correct horse battery";
const SIGNING_KEY = "a".repeat(64);

async function start(): Promise<Mounted> {
  return mount(passcodeAuth, {
    passcode: PASSCODE,
    signingKey: SIGNING_KEY,
  });
}

function cookieFrom(setCookie: string | undefined): string {
  const pair = cookiePair(setCookie);
  expect(pair).toBeDefined();
  return pair ?? "";
}

function login(mounted: Mounted): Promise<string> {
  return mounted
    .dispatch(
      LOGIN_PATH,
      request({
        method: "POST",
        url: LOGIN_PATH,
        body: `passcode=${encodeURIComponent(PASSCODE)}`,
      }),
    )
    .then((out) => {
      expect(out.status).toBe(303);
      expect(out.headers.location).toBe("/");
      return cookieFrom(out.headers["set-cookie"]);
    });
}

describe("passcode auth", () => {
  it("redirects a logged-out page request before route admission", async () => {
    const mounted = await start();
    try {
      const { reply, next } = await mounted.gate(request({ url: "/" }));
      expect(next).toBe(false);
      expect(reply.status).toBe(303);
      expect(reply.headers.location).toBe(LOGIN_PATH);
    } finally {
      await mounted.dispose();
    }
  });

  it("serves the login form as an anonymous route", async () => {
    const mounted = await start();
    try {
      const route = mounted.routes.get(LOGIN_PATH);
      expect(route?.auth).toBe("anonymous");
      const out = await mounted.dispatch(
        LOGIN_PATH,
        request({ url: LOGIN_PATH }),
      );
      expect(out.status).toBe(200);
      expect(out.body).toContain('name="passcode"');
    } finally {
      await mounted.dispose();
    }
  });

  it("mints a cookie that the provider admits", async () => {
    const mounted = await start();
    try {
      const cookie = await login(mounted);
      expect(cookie).toContain("dsh-yawn-auth=");

      const { reply, next } = await mounted.gate(request({ url: "/", cookie }));
      expect(next).toBe(true);
      expect(reply.status).toBe(0);

      const admission = mounted.ctx.connection.admit({
        headers: { host: "localhost:3000", cookie },
      });
      expect("peer" in admission).toBe(true);
    } finally {
      await mounted.dispose();
    }
  });

  it("refuses a tampered cookie", async () => {
    const mounted = await start();
    try {
      const cookie = await login(mounted);
      const tampered = `${cookie.slice(0, -2)}xx`;
      const { reply, next } = await mounted.gate(
        request({ url: "/", cookie: tampered }),
      );
      expect(next).toBe(false);
      expect(reply.status).toBe(303);
      expect(reply.headers.location).toBe(LOGIN_PATH);
    } finally {
      await mounted.dispose();
    }
  });

  it("refuses a wrong passcode", async () => {
    const mounted = await start();
    try {
      const out = await mounted.dispatch(
        LOGIN_PATH,
        request({
          method: "POST",
          url: LOGIN_PATH,
          body: "passcode=wrong",
        }),
      );
      expect(out.status).toBe(401);
      expect(out.headers["set-cookie"]).toBeUndefined();
    } finally {
      await mounted.dispose();
    }
  });

  it("rate-limits repeated failures per peer address", async () => {
    const mounted = await start();
    try {
      const wrong = (remoteAddress: string) =>
        mounted.dispatch(
          LOGIN_PATH,
          request({
            method: "POST",
            url: LOGIN_PATH,
            body: "passcode=wrong",
            remoteAddress,
          }),
        );
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 10; attempt += 1) {
        statuses.push((await wrong("203.0.113.7")).status);
      }
      // The tenth failure from one address is refused; the nine before it
      // still answer with the form.
      expect(statuses).toEqual([
        401, 401, 401, 401, 401, 401, 401, 401, 401, 429,
      ]);
      // The budget is spent, so even the right passcode is refused from that
      // address until the window closes.
      const correct = await mounted.dispatch(
        LOGIN_PATH,
        request({
          method: "POST",
          url: LOGIN_PATH,
          body: `passcode=${encodeURIComponent(PASSCODE)}`,
          remoteAddress: "203.0.113.7",
        }),
      );
      expect(correct.status).toBe(429);
      expect(correct.headers["set-cookie"]).toBeUndefined();
      // Another address has its own budget.
      expect((await wrong("203.0.113.8")).status).toBe(401);
    } finally {
      await mounted.dispose();
    }
  });

  it("clears the cookie on logout", async () => {
    const mounted = await start();
    try {
      const cookie = await login(mounted);
      const out = await mounted.dispatch(
        LOGOUT_PATH,
        request({ url: LOGOUT_PATH, cookie }),
      );
      expect(out.status).toBe(303);
      expect(out.headers.location).toBe(LOGIN_PATH);
      expect(out.headers["set-cookie"]).toContain("Max-Age=0");
    } finally {
      await mounted.dispose();
    }
  });

  it("keeps readiness public", async () => {
    const mounted = await start();
    try {
      expect(mounted.routes.get(HEALTH_PATH)?.auth).toBe("anonymous");
      const out = await mounted.dispatch(
        HEALTH_PATH,
        request({ url: HEALTH_PATH }),
      );
      expect(out.status).toBe(200);
      expect(out.body).toBe("ok\n");
    } finally {
      await mounted.dispose();
    }
  });

  it("refuses the leftover launch-token URL even with a valid cookie", async () => {
    const mounted = await start();
    try {
      const cookie = await login(mounted);
      const { reply } = await mounted.gate(
        request({ url: "/?token=process-token", cookie }),
      );
      expect(reply.status).toBe(303);
      expect(reply.headers.location).toBe(LOGIN_PATH);
    } finally {
      await mounted.dispose();
    }
  });

  it("reopens a cross-site navigation on a trusted host", async () => {
    const mounted = await start();
    try {
      const crossSite = {
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "navigate",
      };
      const { reply } = await mounted.gate(
        request({ url: "/", headers: crossSite }),
      );
      expect(reply.status).toBe(200);
      expect(reply.body).toContain('content="0;url=/"');

      const foreign = await mounted.gate(
        request({
          url: "/",
          host: "evil.example",
          headers: crossSite,
        }),
      );
      expect(foreign.reply.status).toBe(403);
    } finally {
      await mounted.dispose();
    }
  });

  it("does not start without a long-enough passcode", async () => {
    await expect(
      mount(passcodeAuth, { passcode: "short", signingKey: SIGNING_KEY }),
    ).rejects.toThrow(PASSCODE_ENV);
  });
});
