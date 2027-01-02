/**
 * Keep dsh's Code review page out of the Web navigation.
 *
 * The page comes from dsh's optional Forge bundle: its
 * `@deepseek-ai/dsh-experimental-client-ui-forge` package registers a
 * top-level panel with id `forge-review` plus its sidebar row and review
 * count. Its change-request and worktree surfaces remain useful, while the
 * review page assumes a host checkout that a sandboxed session does not have.
 *
 * The Forge bundle is installed after this bundle when a user enables it, so
 * a row in this bundle's patch layer cannot disable its panel. Intercepting
 * its slot registrations instead works regardless of bundle order, keeps
 * the rest of the Forge UI intact, and follows live plugin enablement.
 *
 * @module @zhming0/dsh-yawn/client/review-page
 */

import type { Context } from "@deepseek-ai/cordis";

import { originalService, replaceProperty } from "../core/property.js";

/** Panel id and sidebar list id the Forge package registers. */
const REVIEW_PANEL = "forge-review";

interface Registration {
  name: string;
  id?: string;
  key?: string;
}

/** Whether a slot registration belongs to the top-level Code review page. */
export function isReviewPageRegistration(options: Registration): boolean {
  return (
    (options.name === "main" && options.key === REVIEW_PANEL) ||
    (options.name === "sidebar.panellist" && options.id === REVIEW_PANEL) ||
    (options.name === "sidebar.panellist.trailing" &&
      options.id === REVIEW_PANEL)
  );
}

/**
 * Skip registrations for the Code review page and its navigation entry.
 * The disposer restores the registry's original `register` method.
 */
export function installHiddenReviewPage(ctx: Context): void {
  // `ctx.slots` is a Cordis proxy that rebinds `this.ctx` per caller; define
  // the wrapper on the instance behind it and forward the caller's `this`.
  const slots = originalService(ctx.slots);
  ctx.effect(() => {
    const register = slots.register as unknown as (
      this: unknown,
      options: Registration,
      component: unknown,
    ) => () => void;
    const filtered = function (
      this: unknown,
      options: Registration,
      component: unknown,
    ): () => void {
      if (isReviewPageRegistration(options)) {
        return () => {};
      }
      return register.call(this, options, component);
    };
    return replaceProperty(slots, "register", filtered);
  }, "hide Code review page");
}
