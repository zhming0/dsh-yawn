import { readFile, rename, writeFile } from "node:fs/promises";

import { isNotFound } from "./errors.js";

/** Read a file's bytes or UTF-8 text, or undefined when it does not exist. */
export function readIfExists(path: string): Promise<Uint8Array | undefined>;
export function readIfExists(
  path: string,
  encoding: "utf8",
): Promise<string | undefined>;
export async function readIfExists(
  path: string,
  encoding?: "utf8",
): Promise<string | Uint8Array | undefined> {
  try {
    return encoding === "utf8"
      ? await readFile(path, encoding)
      : await readFile(path);
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    throw error;
  }
}

/** Write a file beside its destination and rename it into place. */
export async function writeFileAtomic(
  path: string,
  data: string | Uint8Array,
  mode = 0o600,
) {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, data, { mode });
  await rename(temporary, path);
}
