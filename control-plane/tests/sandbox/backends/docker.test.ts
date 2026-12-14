import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  DockerBackend,
  testing as dockerTesting,
} from "../../../src/sandbox/backends/docker.js";

describe("docker backend", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-control-plane-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("derives stable sandbox names and parses docker inspect output", () => {
    expect(dockerTesting.sandboxName("session one")).toMatch(
      /^dsh-[a-f0-9]{16}$/,
    );
    expect(dockerTesting.sandboxName("session one")).toBe(
      dockerTesting.sandboxName("session one"),
    );
    expect(
      dockerTesting.parseInspect(
        JSON.stringify([
          {
            Id: "container-one",
            Config: { Labels: { "dsh.session": "session one" } },
            State: { Status: "exited" },
          },
        ]),
      ),
    ).toEqual({
      containerId: "container-one",
      sessionId: "session one",
      status: "exited",
    });
  });

  it("recovers a Docker container created before its session was saved", async () => {
    const commandLog = join(directory, "docker-commands.jsonl");
    const docker = join(directory, "fake-docker.mjs");
    await writeFile(
      docker,
      `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(commandLog)}, JSON.stringify({
  args,
  registrationToken: process.env.DSH_YAWN_REGISTRATION_TOKEN,
}) + "\\n");
if (args[0] === "run") process.exit(1);
if (args[0] === "inspect") process.stdout.write(JSON.stringify([{
  Id: "existing-container",
  Config: { Labels: { "dsh.session": "session-one" } },
  State: { Status: "exited" }
}]));
`,
      { mode: 0o700 },
    );
    const backend = new DockerBackend({
      image: "runner:large",
      binary: docker,
      controlPlaneUrl: "ws://host.docker.internal:8081/tunnel",
      registrationToken: "token-value",
    });

    const handle = await backend.provision({
      sessionId: "session-one",
      repositoryUrl: "https://github.com/example/repo.git",
    });

    expect(handle).toEqual({
      sandboxId: dockerTesting.sandboxName("session-one"),
      reference: {
        containerId: "existing-container",
        sandboxId: dockerTesting.sandboxName("session-one"),
      },
    });
    const commands = (await readFile(commandLog, "utf8"))
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { args: string[]; registrationToken?: string },
      );
    expect(commands.map(({ args }) => args[0])).toEqual([
      "run",
      "inspect",
      "start",
    ]);
    expect(commands[0]?.args.slice(0, 4)).toEqual([
      "run",
      "--detach",
      "--user",
      "1000:1000",
    ]);
    expect(commands[0]?.args).toContain(
      "DSH_YAWN_CONTROL_PLANE_URL=ws://host.docker.internal:8081/tunnel",
    );
    // The token reaches the container through the environment of the command
    // that runs docker, so no argument carries its value.
    expect(commands[0]?.args).toContain("DSH_YAWN_REGISTRATION_TOKEN");
    expect(commands[0]?.args.join(" ")).not.toContain("token-value");
    expect(commands[0]?.registrationToken).toBe("token-value");
    expect(commands[0]?.args.at(-1)).toBe("runner:large");
    expect(commands[2]?.args).toEqual(["start", "existing-container"]);
  });
});
