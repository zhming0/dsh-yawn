import { afterEach, describe, expect, it, vi } from "vitest";

import { IdleSchedule } from "../../src/sandbox/manager/idle.js";

describe("idle schedule", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("warns and re-arms when a suspend attempt fails", async () => {
    vi.useFakeTimers();
    const warnings: string[] = [];
    let attempts = 0;
    const idle = new IdleSchedule({
      idleMsFor: () => 5,
      ready: async () => {},
      hibernate: async () => {
        attempts += 1;
        throw new Error("bundle too large");
      },
      warn: (message) => warnings.push(message),
    });
    idle.schedule("session-one");
    await vi.advanceTimersByTimeAsync(40);
    idle.dispose();
    expect(attempts).toBeGreaterThan(1);
    expect(warnings[0]).toMatch(
      /could not suspend session-one.*bundle too large/,
    );
  });
});
