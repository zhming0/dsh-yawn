import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

import { Context } from "@deepseek-ai/cordis";
import * as connectionPlugin from "@deepseek-ai/dsh-client-connection";

export interface Reply {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export function reply(): Reply {
  return { status: 0, headers: {}, body: "" };
}

export function response(out: Reply): ServerResponse {
  return {
    writeHead(status: number, headers?: Record<string, string>) {
      out.status = status;
      Object.assign(out.headers, headers ?? {});
      return this;
    },
    setHeader(name: string, value: string) {
      out.headers[name] = value;
      return this;
    },
    end(body?: string) {
      out.body = body ?? "";
      return this;
    },
  } as unknown as ServerResponse;
}

export function request(
  options: {
    method?: string;
    url?: string;
    host?: string;
    cookie?: string;
    body?: string;
    contentType?: string;
    remoteAddress?: string;
    headers?: Record<string, string>;
  } = {},
): IncomingMessage {
  const headers: Record<string, string> = {
    host: options.host ?? "localhost:3000",
    ...options.headers,
  };
  if (options.cookie !== undefined) {
    headers.cookie = options.cookie;
  }
  if (options.body !== undefined) {
    headers["content-type"] =
      options.contentType ?? "application/x-www-form-urlencoded";
    headers["content-length"] = String(Buffer.byteLength(options.body));
  }
  const stream = Readable.from(
    options.body === undefined ? [] : [Buffer.from(options.body)],
  );
  return Object.assign(stream, {
    method: options.method ?? "GET",
    url: options.url ?? "/",
    headers,
    socket: { remoteAddress: options.remoteAddress ?? "127.0.0.1" },
  }) as unknown as IncomingMessage;
}

/** One route the fake WebServer holds. */
export interface MountedRoute {
  readonly path: string;
  readonly auth?: string;
  readonly handler: (
    request: IncomingMessage,
    response: ServerResponse,
    peer?: unknown,
  ) => unknown;
}

export interface Mounted {
  readonly ctx: Context;
  readonly routes: Map<string, MountedRoute>;
  /** Run the `webserver/request` waterfall the way the WebServer would. */
  gate(request: IncomingMessage): Promise<{ reply: Reply; next: boolean }>;
  /** Call one registered route by path. */
  dispatch(path: string, request: IncomingMessage): Promise<Reply>;
  dispose(): Promise<void>;
}

/**
 * Mount the real Connection plugin (so `admit`, the provider registry, and the
 * Host/Origin fence are real) plus one auth row, over a fake WebServer that
 * only records routes and index injections.
 */
export async function mount(
  plugin: {
    name: string;
    inject: string[];
    apply: (ctx: Context, config?: never) => unknown;
  },
  config: Record<string, unknown>,
  options: { trustedHosts?: string[]; protocol?: "http:" | "https:" } = {},
): Promise<Mounted> {
  const ctx = new Context();
  const routes = new Map<string, MountedRoute>();
  ctx.provide("webServer", {
    protocol: options.protocol ?? "http:",
    host: "127.0.0.1",
    url: new URL("http://127.0.0.1:3000/"),
    register(route: MountedRoute) {
      routes.set(route.path, route);
      return () => {
        routes.delete(route.path);
      };
    },
    on() {
      return () => {};
    },
  });
  await ctx.plugin(connectionPlugin, {
    trustedHosts: options.trustedHosts ?? [],
  });
  await ctx.plugin(plugin as never, config as never);
  return {
    ctx,
    routes,
    async gate(incoming) {
      const out = reply();
      let next = false;
      await ctx.waterfall(
        "webserver/request",
        incoming,
        response(out) as never,
        async () => {
          next = true;
        },
      );
      return { reply: out, next };
    },
    async dispatch(path, incoming) {
      const route = routes.get(path);
      if (route === undefined) {
        throw new Error(`no route ${path}`);
      }
      const out = reply();
      await route.handler(incoming, response(out));
      return out;
    },
    dispose: async () => {
      await ctx.fiber.dispose();
    },
  };
}

/** The value of one Set-Cookie pair, without attributes. */
export function cookiePair(setCookie: string | undefined): string | undefined {
  return setCookie?.split(";")[0];
}
