import { symbols, type Context } from "@deepseek-ai/cordis";
import { describe, expect, it } from "vitest";

import {
  installHiddenReviewPage,
  isReviewPageRegistration,
} from "../../src/client/review-page.js";

describe("isReviewPageRegistration", () => {
  it("matches the review page's sidebar entry, count, and main panel", () => {
    expect(
      isReviewPageRegistration({ name: "main", key: "forge-review" }),
    ).toBe(true);
    expect(
      isReviewPageRegistration({
        name: "sidebar.panellist",
        id: "forge-review",
      }),
    ).toBe(true);
    expect(
      isReviewPageRegistration({
        name: "sidebar.panellist.trailing",
        id: "forge-review",
      }),
    ).toBe(true);
  });

  it("leaves other panels and slots alone", () => {
    for (const options of [
      { name: "main", key: "conversation" },
      { name: "main", key: "plugins" },
      { name: "sidebar.panellist", id: "plugins" },
      { name: "sidebar.panellist.trailing", id: "schedules" },
      { name: "forge.diff.line.annotation", key: "review" },
    ]) {
      expect(isReviewPageRegistration(options)).toBe(false);
    }
  });
});

describe("installHiddenReviewPage", () => {
  it("drops review page registrations, preserves caller contexts, and restores the prototype method", () => {
    const calls: Array<{
      receiver: unknown;
      options: { name: string; id?: string; key?: string };
    }> = [];
    class FakeSlots {
      register(
        options: { name: string; id?: string; key?: string },
        _component: unknown,
      ) {
        calls.push({ receiver: this, options });
        return () => {};
      }
    }
    const slots = new FakeSlots();
    const proxy = new Proxy(slots, {
      get(target, property, receiver) {
        if (property === symbols.original) {
          return target;
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    let dispose: (() => void) | undefined;
    const ctx = {
      slots: proxy,
      effect(effect: () => () => void) {
        dispose = effect();
        return () => {};
      },
    } as unknown as Context;

    installHiddenReviewPage(ctx);
    const callerA = { context: "a" };
    const callerB = { context: "b" };
    expect(Object.hasOwn(slots, "register")).toBe(true);
    slots.register.call(
      callerA,
      { name: "main", key: "forge-review" },
      () => null,
    );
    slots.register.call(
      callerA,
      { name: "sidebar.panellist", id: "forge-review" },
      () => null,
    );
    slots.register.call(
      callerA,
      { name: "main", key: "conversation" },
      () => null,
    );
    slots.register.call(
      callerB,
      { name: "sidebar.panellist", id: "plugins" },
      () => null,
    );

    expect(calls).toEqual([
      { receiver: callerA, options: { name: "main", key: "conversation" } },
      {
        receiver: callerB,
        options: { name: "sidebar.panellist", id: "plugins" },
      },
    ]);

    dispose?.();
    expect(Object.hasOwn(slots, "register")).toBe(false);
    slots.register.call(
      callerB,
      { name: "main", key: "forge-review" },
      () => null,
    );
    expect(calls.at(-1)).toEqual({
      receiver: callerB,
      options: { name: "main", key: "forge-review" },
    });
  });
});
