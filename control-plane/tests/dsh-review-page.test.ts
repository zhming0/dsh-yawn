import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { expect, it } from "vitest";

const run = promisify(execFile);

/**
 * The client filter hides the Forge package's Code review page by its pinned
 * id and slot names. This downloads that package and fails when a dsh bump
 * moves or renames the page registrations, so the filter cannot silently stop
 * matching.
 */
it("the pinned Forge package registers the hidden review page under forge-review", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as { devDependencies: Record<string, string> };
  const version = manifest.devDependencies["@deepseek-ai/dsh-agent"];
  if (version === undefined) {
    throw new Error("control plane does not pin @deepseek-ai/dsh-agent");
  }
  const dir = await mkdtemp(join(tmpdir(), "dsh-review-page-"));
  try {
    const { stdout } = await run(
      "npm",
      [
        "pack",
        `@deepseek-ai/dsh-experimental-client-ui-forge@${version}`,
        "--pack-destination",
        dir,
      ],
      { cwd: dir },
    );
    const tarball = stdout.trim();
    await run("tar", ["-xzf", join(dir, tarball), "-C", dir]);
    const source = await readFile(
      join(dir, "package", "src", "client", "review-page", "review-mount.ts"),
      "utf8",
    );
    expect(source).toContain(
      "export const REVIEW_PANEL = 'forge-review' as MainPanelId",
    );
    expect(source).toContain("name: 'main'");
    expect(source).toContain("key: REVIEW_PANEL");
    expect(source).toContain("name: 'sidebar.panellist', id: REVIEW_PANEL");
    expect(source).toContain(
      "name: 'sidebar.panellist.trailing', id: REVIEW_PANEL",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 180_000);
