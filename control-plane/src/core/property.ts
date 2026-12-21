import { symbols } from "@deepseek-ai/cordis";

/** Define an own property, returning the undo that removes it. */
export function replaceProperty(target: object, name: string, value: unknown) {
  Object.defineProperty(target, name, {
    configurable: true,
    writable: true,
    value,
  });
  return () => Reflect.deleteProperty(target, name);
}

/** The service instance behind a Cordis service proxy. */
export function originalService<T extends object>(service: T) {
  return (Reflect.get(service, symbols.original) as T | undefined) ?? service;
}
