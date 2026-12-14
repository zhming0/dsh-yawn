import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import * as passcodeAuth from "../../src/auth/passcode-auth.js";
import { LOGIN_PATH } from "../../src/auth/passcode-auth.js";
import { cookiePair, mount, request } from "./harness.js";

const PASSCODE = "correct horse battery";

async function login(): Promise<string> {
  const mounted = await mount(passcodeAuth, {
    passcode: PASSCODE,
  });
  try {
    const out = await mounted.dispatch(
      LOGIN_PATH,
      request({
        method: "POST",
        url: LOGIN_PATH,
        body: `passcode=${encodeURIComponent(PASSCODE)}`,
      }),
    );
    expect(out.status).toBe(303);
    const cookie = cookiePair(out.headers["set-cookie"]);
    expect(cookie).toContain("dsh-yawn-auth=");
    return cookie ?? "";
  } finally {
    await mounted.dispose();
  }
}

describe("auth cookie key", () => {
  it("survives a host restart through $DSH_HOME", async () => {
    const home = await mkdtemp(join(tmpdir(), "dsh-yawn-auth-"));
    const previous = process.env.DSH_HOME;
    process.env.DSH_HOME = home;
    try {
      const cookie = await login();

      // A fresh row and Connection, as after a host restart, must accept the
      // cookie signed by the key the first process wrote.
      const restarted = await mount(passcodeAuth, {
        passcode: PASSCODE,
      });
      try {
        const admission = restarted.ctx.connection.admit({
          headers: { host: "localhost:3000", cookie },
        });
        expect("peer" in admission).toBe(true);
      } finally {
        await restarted.dispose();
      }
    } finally {
      if (previous === undefined) {
        delete process.env.DSH_HOME;
      } else {
        process.env.DSH_HOME = previous;
      }
      await rm(home, { recursive: true, force: true });
    }
  });

  it("rejects a cookie from another $DSH_HOME", async () => {
    const firstHome = await mkdtemp(join(tmpdir(), "dsh-yawn-auth-"));
    const secondHome = await mkdtemp(join(tmpdir(), "dsh-yawn-auth-"));
    const previous = process.env.DSH_HOME;
    try {
      process.env.DSH_HOME = firstHome;
      const cookie = await login();

      process.env.DSH_HOME = secondHome;
      const other = await mount(passcodeAuth, {
        passcode: PASSCODE,
      });
      try {
        const admission = other.ctx.connection.admit({
          headers: { host: "localhost:3000", cookie },
        });
        expect("rejection" in admission).toBe(true);
      } finally {
        await other.dispose();
      }
    } finally {
      if (previous === undefined) {
        delete process.env.DSH_HOME;
      } else {
        process.env.DSH_HOME = previous;
      }
      await rm(firstHome, { recursive: true, force: true });
      await rm(secondHome, { recursive: true, force: true });
    }
  });
});
