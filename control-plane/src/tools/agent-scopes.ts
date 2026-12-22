import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";

import { errorMessage } from "../core/errors.js";

type AgentFiber = ReturnType<Context["inject"]>;

/**
 * Tracks the Cordis injection fibers installed on live agents, so per-agent
 * prompt rows can dispose them on agent disposal and row unload.
 */
export class AgentScopes {
  private readonly fibers = new Map<Agent, AgentFiber>();
  private readonly disposals = new Set<Promise<void>>();

  constructor(
    private readonly label: string,
    private readonly warn: (message: string) => void,
  ) {}

  /** Install one agent's fiber once; `inject` runs only for a new agent. */
  install(agent: Agent, inject: () => AgentFiber): void {
    if (this.fibers.has(agent)) {
      return;
    }
    this.fibers.set(agent, inject());
  }

  /** Dispose one agent's fiber without letting a cleanup failure escape. */
  dispose(agent: Agent): void {
    const fiber = this.fibers.get(agent);
    if (fiber === undefined) {
      return;
    }
    this.fibers.delete(agent);
    const task = fiber.dispose().catch((error: unknown) => {
      this.warn(`${this.label}: prompt cleanup failed: ${errorMessage(error)}`);
    });
    this.disposals.add(task);
    void task.finally(() => {
      this.disposals.delete(task);
    });
  }

  /** Dispose every fiber and await any cleanup still in flight. */
  async disposeAll(): Promise<void> {
    const fibers = [...this.fibers.values()];
    this.fibers.clear();
    await Promise.all([
      ...fibers.map((fiber) => fiber.dispose()),
      ...this.disposals,
    ]);
  }
}
