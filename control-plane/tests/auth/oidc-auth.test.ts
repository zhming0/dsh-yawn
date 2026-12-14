import { describe, expect, it } from "vitest";

import * as oidcAuth from "../../src/auth/oidc-auth.js";
import type { OidcLibrary } from "../../src/auth/oidc-auth.js";
import { LOGIN_PATH, LOGOUT_PATH } from "../../src/auth/auth-core.js";
import { cookiePair, mount, request, type Mounted } from "./harness.js";

const REDIRECT = "https://dsh.example/oidc/callback";
const SIGNING_KEY = "b".repeat(64);
const CALLBACK_PATH = new URL(REDIRECT).pathname;

function library(
  email = "alice@example.com",
  emailVerified: unknown = true,
  onGrant?: (configuration: unknown, current: URL, checks: unknown) => void,
): OidcLibrary {
  return {
    randomPKCECodeVerifier: () => "verifier",
    calculatePKCECodeChallenge: async () => "challenge",
    randomState: () => "state",
    randomNonce: () => "nonce",
    allowInsecureRequests: () => "insecure",
    discovery: async () => ({}),
    buildAuthorizationUrl: (
      _configuration: unknown,
      parameters: Record<string, string>,
    ) => {
      const url = new URL("https://idp.example/authorize");
      for (const [key, value] of Object.entries(parameters)) {
        url.searchParams.set(key, value);
      }
      return url;
    },
    authorizationCodeGrant: async (
      configuration: unknown,
      current: URL,
      checks: unknown,
    ) => {
      onGrant?.(configuration, current, checks);
      return {
        claims: () => ({ email, email_verified: emailVerified }),
      } as never;
    },
  } as unknown as OidcLibrary;
}

interface StartOptions {
  library?: OidcLibrary;
  allowedEmails?: string[];
  allowedDomains?: string[];
  redirectUrl?: string;
  allowUnverifiedEmail?: boolean;
}

async function start(options: StartOptions = {}): Promise<Mounted> {
  return mount(
    oidcAuth,
    {
      issuer: "https://idp.example",
      clientId: "client",
      redirectUrl: options.redirectUrl ?? REDIRECT,
      allowedEmails: options.allowedEmails ?? ["alice@example.com"],
      allowedDomains: options.allowedDomains,
      allowUnverifiedEmail: options.allowUnverifiedEmail,
      library: options.library ?? library(),
      signingKey: SIGNING_KEY,
    },
    { trustedHosts: ["dsh.example"] },
  );
}

function callback(
  mounted: Mounted,
  url = `${CALLBACK_PATH}?state=state&code=code`,
): Promise<{
  reply: { status: number; headers: Record<string, string>; body: string };
  next: boolean;
}> {
  return mounted.gate(request({ url, host: "dsh.example" }));
}

describe("OIDC auth", () => {
  it("starts the authorization code flow with state, nonce, and PKCE", async () => {
    const mounted = await start();
    try {
      const out = await mounted.dispatch(
        LOGIN_PATH,
        request({ url: LOGIN_PATH, host: "dsh.example" }),
      );
      expect(out.status).toBe(303);
      const target = new URL(out.headers.location ?? "");
      expect(target.origin).toBe("https://idp.example");
      expect(target.searchParams.get("state")).toBe("state");
      expect(target.searchParams.get("nonce")).toBe("nonce");
      expect(target.searchParams.get("code_challenge")).toBe("challenge");
      expect(target.searchParams.get("code_challenge_method")).toBe("S256");
      expect(out.headers["set-cookie"]).toBeUndefined();
    } finally {
      await mounted.dispose();
    }
  });

  it("mints a cookie after an allowed callback and admits it", async () => {
    const mounted = await start();
    try {
      await mounted.dispatch(
        LOGIN_PATH,
        request({ url: LOGIN_PATH, host: "dsh.example" }),
      );
      const out = await callback(mounted);
      expect(out.next).toBe(false);
      expect(out.reply.status).toBe(303);
      expect(out.reply.headers.location).toBe("/");
      const cookie = cookiePair(out.reply.headers["set-cookie"]);
      expect(cookie).toContain("dsh-yawn-auth=");

      const page = await mounted.gate(
        request({ url: "/", host: "dsh.example", cookie: cookie ?? "" }),
      );
      expect(page.next).toBe(true);
      expect(page.reply.status).toBe(0);
    } finally {
      await mounted.dispose();
    }
  });

  it("exchanges the code with the verifier, state, and nonce stored at login", async () => {
    const grants: unknown[] = [];
    const mounted = await start({
      library: library(
        "alice@example.com",
        true,
        (_configuration, _current, checks) => {
          grants.push(checks);
        },
      ),
    });
    try {
      await mounted.dispatch(
        LOGIN_PATH,
        request({ url: LOGIN_PATH, host: "dsh.example" }),
      );
      const out = await callback(mounted);
      expect(out.reply.status).toBe(303);
      expect(grants).toEqual([
        {
          pkceCodeVerifier: "verifier",
          expectedState: "state",
          expectedNonce: "nonce",
        },
      ]);
    } finally {
      await mounted.dispose();
    }
  });

  it("refuses an email outside the allowlist", async () => {
    const mounted = await start({ library: library("bob@example.com") });
    try {
      await mounted.dispatch(
        LOGIN_PATH,
        request({ url: LOGIN_PATH, host: "dsh.example" }),
      );
      const out = await callback(mounted);
      expect(out.reply.status).toBe(401);
      expect(out.reply.headers["set-cookie"]).toBeUndefined();
    } finally {
      await mounted.dispose();
    }
  });

  it("accepts an unverified email by default", async () => {
    const mounted = await start({
      library: library("alice@example.com", false),
    });
    try {
      await mounted.dispatch(
        LOGIN_PATH,
        request({ url: LOGIN_PATH, host: "dsh.example" }),
      );
      const out = await callback(mounted);
      expect(out.reply.status).toBe(303);
      expect(out.reply.headers.location).toBe("/");
    } finally {
      await mounted.dispose();
    }
  });

  it("refuses an unverified email when verification is required", async () => {
    const mounted = await start({
      library: library("alice@example.com", false),
      allowUnverifiedEmail: false,
    });
    try {
      await mounted.dispatch(
        LOGIN_PATH,
        request({ url: LOGIN_PATH, host: "dsh.example" }),
      );
      const out = await callback(mounted);
      expect(out.reply.status).toBe(401);
      expect(out.reply.headers["set-cookie"]).toBeUndefined();
    } finally {
      await mounted.dispose();
    }
  });

  it("answers /healthz without contacting the issuer", async () => {
    let discoveries = 0;
    const fake = library();
    fake.discovery = async () => {
      discoveries += 1;
      return {} as never;
    };
    const mounted = await start({ library: fake });
    try {
      const out = await mounted.dispatch(
        "/healthz",
        request({ url: "/healthz", host: "dsh.example" }),
      );
      expect(out.status).toBe(200);
      expect(out.body).toBe("ok\n");
      expect(discoveries).toBe(0);
    } finally {
      await mounted.dispose();
    }
  });

  it("refuses a callback with an unknown state", async () => {
    let grants = 0;
    const mounted = await start({
      library: library("alice@example.com", true, () => {
        grants += 1;
      }),
    });
    try {
      const out = await callback(
        mounted,
        `${CALLBACK_PATH}?state=unknown&code=code`,
      );
      expect(out.reply.status).toBe(401);
      expect(out.reply.headers["set-cookie"]).toBeUndefined();
      expect(grants).toBe(0);
    } finally {
      await mounted.dispose();
    }
  });

  it("does not let a foreign Host reach the callback", async () => {
    const mounted = await start();
    try {
      const out = await mounted.gate(
        request({
          url: `${CALLBACK_PATH}?state=state&code=code`,
          host: "evil.example",
        }),
      );
      expect(out.reply.status).toBe(403);
    } finally {
      await mounted.dispose();
    }
  });

  it("refuses dsh's launch-token index URL", async () => {
    const mounted = await start();
    try {
      const out = await mounted.gate(
        request({ url: "/?token=process-token", host: "dsh.example" }),
      );
      expect(out.reply.status).toBe(303);
      expect(out.reply.headers.location).toBe(LOGIN_PATH);
    } finally {
      await mounted.dispose();
    }
  });

  it("opens the sign-in page from another site again from this one", async () => {
    const mounted = await start();
    try {
      const crossSite = {
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "navigate",
      };
      const page = await mounted.gate(
        request({ url: LOGIN_PATH, host: "dsh.example", headers: crossSite }),
      );
      expect(page.reply.status).toBe(200);
      expect(page.reply.body).toContain('content="0;url=/login"');

      const foreign = await mounted.gate(
        request({ url: LOGIN_PATH, host: "evil.example", headers: crossSite }),
      );
      expect(foreign.reply.status).toBe(403);
    } finally {
      await mounted.dispose();
    }
  });

  it("keeps the gate closed when configuration is invalid", async () => {
    for (const options of [
      { allowedEmails: [], allowedDomains: [] },
      { redirectUrl: "http://example.com/callback" },
    ]) {
      const mounted = await start(options);
      try {
        const login = await mounted.dispatch(
          LOGIN_PATH,
          request({ url: LOGIN_PATH, host: "dsh.example" }),
        );
        expect(login.status).toBe(503);
        const health = await mounted.dispatch(
          "/healthz",
          request({ url: "/healthz", host: "dsh.example" }),
        );
        expect(health.status).toBe(503);

        const index = await mounted.gate(
          request({ url: "/?token=process-token", host: "dsh.example" }),
        );
        expect(index.reply.headers.location).toBe(LOGIN_PATH);
      } finally {
        await mounted.dispose();
      }
    }
  });

  it("clears the cookie on logout", async () => {
    const mounted = await start();
    try {
      await mounted.dispatch(
        LOGIN_PATH,
        request({ url: LOGIN_PATH, host: "dsh.example" }),
      );
      const authorized = await callback(mounted);
      const cookie = cookiePair(authorized.reply.headers["set-cookie"]);
      const out = await mounted.dispatch(
        LOGOUT_PATH,
        request({
          url: LOGOUT_PATH,
          host: "dsh.example",
          cookie: cookie ?? "",
        }),
      );
      expect(out.status).toBe(303);
      expect(out.headers.location).toBe(LOGIN_PATH);
      expect(out.headers["set-cookie"]).toContain("Max-Age=0");
    } finally {
      await mounted.dispose();
    }
  });
});
