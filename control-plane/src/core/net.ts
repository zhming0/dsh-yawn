import type { Server } from "node:http";

/** Listen until bound, rejecting on a startup error. */
export function listenOn(server: Server, port: number, bind?: string) {
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, bind, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

/** The bound port, for callers and tests that construct servers with port 0. */
export function listeningPort(server: Server, label: string): number {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error(`${label} is not listening`);
  }
  return address.port;
}
