import type {
  InvocationDescriptor,
  TypertSchema,
} from "@deepseek-ai/dsh-typert-protocol";

/** A string schema shared by the browser-facing RPC descriptors. */
export const stringSchema: TypertSchema<string> = {
  parse(value: unknown): string {
    if (typeof value !== "string") {
      throw new TypeError("expected a string");
    }
    return value;
  },
};

/** One descriptor parameter, or a name whose schema is `stringSchema`. */
export type RemoteParameter = string | { name: string; schema: TypertSchema };

/**
 * Describe one browser-facing sandboxManager invocation. The gateway accepts
 * one wire namespace per host service, so every method this package owns lives
 * in the manager's own namespace.
 */
export function describeRemote(
  method: string,
  parameters: readonly RemoteParameter[],
  result: TypertSchema,
): InvocationDescriptor {
  const id = `@zhming0/dsh-yawn#sandboxManager/${method}`;
  return {
    id,
    service: "sandboxManager",
    namespace: "sandboxManager",
    method,
    invocation: { kind: "direct" },
    parameters: parameters.map((parameter) => {
      const { name, schema } =
        typeof parameter === "string"
          ? { name: parameter, schema: stringSchema }
          : parameter;
      return {
        name,
        wire: name,
        source: "json",
        codec: {
          mode: "strict",
          typeSymbol: `${id}:${name}`,
          create: () => schema,
        },
      };
    }),
    result: {
      mode: "strict",
      typeSymbol: `${id}:result`,
      create: () => result,
    },
  };
}
