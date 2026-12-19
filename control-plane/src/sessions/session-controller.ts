/**
 * Keeps session creation on the control plane's host filesystem.
 *
 * dsh's `SessionController.create` canonicalizes the new Session header's cwd
 * through `ctx.fs.resolve` before the new Agent exists. A New Session request
 * from the Web UI arrives outside any agent turn, so this package's
 * `SandboxFileSystem` answers that call in the host world. The `create_session`
 * tool makes the same call from inside the calling agent's turn, where the
 * inherited initiator makes the filesystem resolve the new Session's directory
 * in the caller's sandbox instead: another workspace's anchor fails to resolve
 * there, and the caller's own workspace canonicalizes to the sandbox path,
 * which the workspace attach check then rejects on the host.
 *
 * Session creation belongs to the host, not to any existing agent's sandbox.
 * Wrap the live service's `create` to run it inside
 * `agents.withoutInitiator(...)`. The stock row and its prototype remote
 * markers stay untouched; the wrapper is an own property and disposing the row
 * removes it.
 *
 * @module @zhming0/dsh-yawn/session-controller
 */

import { symbols, type Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-api-session-controller";

type SessionControllerService = Context["sessionController"];
type SessionAgents = Pick<Context["agents"], "withoutInitiator">;
type CreateSession = SessionControllerService["create"];

/**
 * Wrap the live `sessionController.create` so it runs without an inherited
 * initiator. Returns the undo.
 * @param controller - the service instance, with any cordis proxy removed.
 * @param agents - the Agent registry whose initiator scope is cleared.
 */
export function createWithoutInitiator(
  controller: Pick<SessionControllerService, "create">,
  agents: SessionAgents,
): () => void {
  const stock = controller.create;
  const wrapped = function (
    this: SessionControllerService,
    request: Parameters<CreateSession>[0],
  ): ReturnType<CreateSession> {
    return agents.withoutInitiator(() => stock.call(this, request));
  };
  Object.defineProperty(controller, "create", {
    configurable: true,
    writable: true,
    value: wrapped,
  });
  return () => {
    Reflect.deleteProperty(controller, "create");
  };
}

export const name = "sandbox-session-controller";

/**
 * Wait for the service instead of injecting it, like the other wrapping rows,
 * so the row never holds up boot in a composition without it.
 */
export function apply(ctx: Context): void {
  ctx.inject(["sessionController", "agents"], (scope) => {
    // `scope.sessionController` is a cordis proxy that rebinds `this.ctx` per
    // caller; define the wrapper on the instance behind it.
    const controller =
      (Reflect.get(scope.sessionController, symbols.original) as
        | SessionControllerService
        | undefined) ?? scope.sessionController;
    scope.effect(() => createWithoutInitiator(controller, scope.agents));
  });
}
