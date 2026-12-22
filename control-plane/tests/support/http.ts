import { request as httpRequest } from "node:http";

export interface Reply {
  status: number;
  headers: Record<string, string | string[]>;
  body: string;
}

/**
 * One HTTP request naming a host the server never resolves. fetch refuses a
 * custom Host header (it is a forbidden header name), so this is plain http.
 */
export function requestWithHost(
  port: number,
  host: string,
  path: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: init.method ?? "GET",
        path,
        headers: { host, ...(init.headers ?? {}) },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers as Record<string, string | string[]>,
            body: Buffer.concat(chunks).toString(),
          });
        });
      },
    );
    outgoing.on("error", reject);
    if (init.body !== undefined) {
      outgoing.end(init.body);
    } else {
      outgoing.end();
    }
  });
}
