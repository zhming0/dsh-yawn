import { execFile } from "node:child_process";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import { afterEach, expect, it } from "vitest";

const execute = promisify(execFile);
const devScript = new URL("../../scripts/dev.mjs", import.meta.url).pathname;
const tunnelAddress = new URL(
  "../../scripts/lib/tunnel-address.mjs",
  import.meta.url,
).pathname;

const caseInsensitive = (() => {
  const directory = mkdtempSync(join(tmpdir(), "dsh-yawn-case-"));
  try {
    writeFileSync(join(directory, "probe"), "");
    return existsSync(join(directory, "PROBE"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
})();

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function fakeCheckout() {
  const base = await mkdtemp(join(tmpdir(), "dsh-yawn-dev-script-"));
  directories.push(base);
  const root = join(base, "checkout");
  const script = join(root, "scripts", "dev.mjs");
  await mkdir(join(root, "scripts", "lib"), { recursive: true });
  await copyFile(devScript, script);
  await copyFile(
    tunnelAddress,
    join(root, "scripts", "lib", "tunnel-address.mjs"),
  );
  await writeFile(join(root, "marker"), "keep");
  return { base, root, script };
}

async function purge(script: string, home: string) {
  try {
    await execute(process.execPath, [
      script,
      "clean",
      "--home",
      home,
      "--purge",
    ]);
    return { status: 0, stderr: "" };
  } catch (error) {
    const failure = error as { code?: unknown; stderr?: unknown };
    return {
      status: typeof failure.code === "number" ? failure.code : 1,
      stderr: typeof failure.stderr === "string" ? failure.stderr : "",
    };
  }
}

// macOS's default filesystem is case-insensitive; skip where it is not.
it.skipIf(!caseInsensitive)(
  "rejects case-variant paths to the checkout and its ancestors",
  async () => {
    const { base, root, script } = await fakeCheckout();
    const aliasBase = join(dirname(base), basename(base).toUpperCase());
    const checkoutAlias = join(aliasBase, "CHECKOUT");
    await access(checkoutAlias);

    for (const home of [checkoutAlias, aliasBase]) {
      const { status, stderr } = await purge(script, home);
      expect(status).toBe(1);
      expect(stderr).toContain("refusing to use");
      expect(await readFile(join(root, "marker"), "utf8")).toBe("keep");
    }
  },
);
