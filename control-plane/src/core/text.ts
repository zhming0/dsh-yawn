import { createHash } from "node:crypto";

/** Plain code-unit ordering, independent of locale. */
export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The first `length` hex characters of a value's SHA-256 digest. */
export function shortHash(value: string, length: number): string {
  return createHash("sha256").update(value).digest("hex").slice(0, length);
}
