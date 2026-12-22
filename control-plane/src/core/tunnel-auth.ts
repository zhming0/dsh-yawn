import { createHash, timingSafeEqual } from "node:crypto";

/** Verifies a runner credential presented on the tunnel handshake. */
export interface TunnelAuthenticator {
  verify(token: string): boolean | Promise<boolean>;
}

/**
 * Accepts the shared registration token the control plane generates for
 * Docker and Kubernetes runners.
 */
export class SharedRegistrationTokenAuthenticator
  implements TunnelAuthenticator
{
  private readonly digests: Buffer[];

  constructor(tokens: readonly string[]) {
    if (tokens.length === 0 || tokens.some((token) => token === "")) {
      throw new Error("the tunnel needs at least one non-empty token");
    }
    this.digests = tokens.map(digest);
  }

  verify(token: string): boolean {
    const candidate = digest(token);
    return this.digests.some((accepted) =>
      timingSafeEqual(accepted, candidate),
    );
  }
}

/** Hashing makes unequal-length secrets comparable in constant time. */
function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}
