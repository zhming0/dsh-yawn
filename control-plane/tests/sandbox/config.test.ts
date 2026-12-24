import { describe, expect, it } from "vitest";

import {
  configSchema,
  parseDeploymentSettings,
  readSetting,
  resolveBootConfig,
} from "../../src/sandbox/config.js";
import { DEFAULT_RUNNER_IMAGE } from "../../src/sandbox/runner-image.js";

const hostedProfile = {
  backend: "buildkite" as const,
  organization: "acme",
  pipeline: "dsh-yawn",
  controlPlaneUrl: "wss://dsh.example.com/tunnel",
};

describe("sandbox provider settings", () => {
  it("keeps a Buildkite profile's explicit token credential", () => {
    const { config } = resolveBootConfig({
      profiles: {
        hosted: {
          ...hostedProfile,
          tokenCredential: "DSH_YAWN_BUILDKITE_ORIGINAL_TOKEN",
        },
      },
    });
    expect(config.profiles.hosted).toMatchObject({
      backend: "buildkite",
      tokenCredential: "DSH_YAWN_BUILDKITE_ORIGINAL_TOKEN",
    });
  });

  it("resolves a per-profile workspace and rejects a relative one", () => {
    const resolved = resolveBootConfig({
      workspace: "/workspace/repository",
      profiles: {
        mac: {
          ...hostedProfile,
          workspace: "/tmp/dsh-yawn/repository",
          platform: "macos",
        },
      },
    }).config;
    expect(resolved.workspace).toBe("/workspace/repository");
    expect(resolved.profiles.mac).toMatchObject({
      workspace: "/tmp/dsh-yawn/repository",
      platform: "macos",
    });

    const expectRejected = (
      config: Parameters<typeof resolveBootConfig>[0],
      warning: string,
    ) => {
      const result = resolveBootConfig(config);
      expect(result.warnings).toEqual([expect.stringContaining(warning)]);
      expect(result.config.profiles).toEqual({});
    };
    expectRejected(
      {
        profiles: {
          bad: { backend: "docker", workspace: "relative/path" },
        },
      },
      "profile bad: workspace must be an absolute path",
    );
    expectRejected(
      {
        profiles: {
          cluster: { backend: "kas", workspace: "/tmp/dsh-yawn/repository" },
        },
      },
      "profile cluster: kas workspace must be under /workspace",
    );
    for (const workspace of ["/workspace/", "/workspace/project/../"]) {
      expectRejected(
        { profiles: { cluster: { backend: "kas", workspace } } },
        "profile cluster: kas workspace must be under /workspace",
      );
    }
    expectRejected(
      {
        profiles: {
          standard: {
            backend: "docker",
            workspace: "/tmp/project/artifacts",
          },
        },
      },
      "profile standard: workspace must not be the artifacts directory",
    );
    expectRejected(
      {
        profiles: {
          hosted: {
            ...hostedProfile,
            platform: "windows",
            workspace: "C:\\dsh-yawn\\Artifacts",
          },
        },
      },
      "profile hosted: workspace must not be the artifacts directory",
    );
    expectRejected(
      {
        profiles: {
          hosted: {
            ...hostedProfile,
            platform: "windows",
            workspace: "/workspace/repository",
          },
        },
      },
      "profile hosted: workspace must be fully qualified on Windows (drive or UNC)",
    );
    const rejectedDockerWorkspaces: Array<[string[], string]> = [
      [
        [
          "/workspace",
          "/workspace/home",
          "/workspace/.dsh-yawn",
          "/workspace/.dsh-yawn/apt-cache",
        ],
        "profile standard: workspace is reserved by the runner",
      ],
      [
        ["/", "/tmp/.."],
        "profile standard: workspace must not be the filesystem root",
      ],
      [
        ["/tmp"],
        "profile standard: workspace must not be directly under the filesystem root",
      ],
      [
        ["/dev/shm", "/dev/shm/repository"],
        "profile standard: docker workspace must not be on ephemeral storage",
      ],
      [
        ["/var/lib/dsh-yawn", "/var/lib/dsh-yawn/setup-done"],
        "profile standard: workspace must not be inside the runner state directory",
      ],
    ];
    for (const [workspaces, warning] of rejectedDockerWorkspaces) {
      for (const workspace of workspaces) {
        expectRejected(
          { profiles: { standard: { backend: "docker", workspace } } },
          warning,
        );
      }
    }
    expectRejected(
      {
        profiles: {
          hosted: {
            ...hostedProfile,
            workspace: "/var/lib/dsh-yawn/setup-done",
          },
        },
      },
      "profile hosted: workspace must not be inside the runner state directory",
    );
    expectRejected(
      {
        profiles: {
          hosted: { ...hostedProfile, workspace: "/workspace" },
        },
      },
      "profile hosted: workspace is reserved by the runner",
    );
  });

  it("defaults a non-Linux profile to a writable workspace", () => {
    const resolved = resolveBootConfig({
      workspace: "/srv/repository",
      profiles: {
        mac: { ...hostedProfile, platform: "macos" },
        windows: { ...hostedProfile, platform: "windows" },
        linux: { ...hostedProfile, pipeline: "dsh-yawn-linux" },
        cluster: { backend: "kas" },
      },
    }).config;
    expect(resolved.profiles.mac?.workspace).toBe("/tmp/dsh-yawn/repository");
    expect(resolved.profiles.windows?.workspace).toBe(
      "C:\\dsh-yawn\\repository",
    );
    expect(resolved.profiles.linux?.workspace).toBeUndefined();
    expect(resolved.profiles.cluster?.workspace).toBeUndefined();
    expect(resolved.workspace).toBe("/srv/repository");
  });

  it("rejects macOS platform on Linux-only backends", () => {
    for (const backend of ["docker", "kas"] as const) {
      const result = resolveBootConfig({
        profiles: { local: { backend, platform: "macos" } },
      });
      expect(result.warnings).toEqual([
        expect.stringContaining(
          "profile local: platform macos is only supported by the buildkite backend",
        ),
      ]);
      expect(result.config.profiles).toEqual({});
    }
    const explicitLinux = resolveBootConfig({
      profiles: { local: { backend: "docker", platform: "linux" } },
    }).config;
    expect(explicitLinux.profiles.local?.platform).toBe("linux");

    const windows = resolveBootConfig({
      profiles: {
        hosted: { ...hostedProfile, platform: "windows" },
      },
    }).config;
    expect(windows.profiles.hosted).toMatchObject({
      platform: "windows",
      workspace: "C:\\dsh-yawn\\repository",
    });
    for (const backend of ["docker", "kas"] as const) {
      const result = resolveBootConfig({
        profiles: { local: { backend, platform: "windows" } },
      });
      expect(result.warnings).toEqual([
        expect.stringContaining(
          "profile local: platform windows is only supported by the buildkite backend",
        ),
      ]);
      expect(result.config.profiles).toEqual({});
    }
  });

  it("names chat as the preset that runs without a sandbox", () => {
    expect(resolveBootConfig({}).config.noSandboxPresets).toEqual(["chat"]);
    expect(
      resolveBootConfig({ noSandboxPresets: ["chat", "review"] }).config
        .noSandboxPresets,
    ).toEqual(["chat", "review"]);
    // The schema default and the resolver default must agree.
    expect(
      configSchema({ stateDir: "/state", repository: "r" }).noSandboxPresets,
    ).toEqual(["chat"]);
  });

  it("resolves each sandbox profile with its own backend settings", () => {
    const single = resolveBootConfig({
      profiles: { standard: { backend: "kas" } },
    }).config;
    expect(single.defaultProfile).toBe("standard");
    expect(single.profiles).toEqual({
      standard: {
        name: "standard",
        backend: "kas",
        namespace: "dsh-yawn",
        warmPool: "dsh-yawn-universal",
        readyTimeoutMs: 180_000,
      },
    });

    const explicit = resolveBootConfig({
      defaultProfile: "large",
      tunnel: { port: 9000 },
      profiles: {
        standard: { backend: "kas", namespace: "team-a" },
        large: { backend: "kas", warmPool: "dsh-large" },
        local: { backend: "docker", image: "runner:dev" },
        remote: {
          backend: "docker",
          controlPlaneUrl: "ws://10.0.0.1:8081/tunnel",
        },
      },
    }).config;
    expect(explicit.defaultProfile).toBe("large");
    expect(explicit.profiles).toEqual({
      standard: {
        name: "standard",
        backend: "kas",
        namespace: "team-a",
        warmPool: "dsh-yawn-universal",
        readyTimeoutMs: 180_000,
      },
      large: {
        name: "large",
        backend: "kas",
        namespace: "dsh-yawn",
        warmPool: "dsh-large",
        readyTimeoutMs: 180_000,
      },
      local: {
        name: "local",
        backend: "docker",
        image: "runner:dev",
        controlPlaneUrl: "ws://host.docker.internal:9000/tunnel",
      },
      remote: {
        name: "remote",
        backend: "docker",
        image: DEFAULT_RUNNER_IMAGE,
        controlPlaneUrl: "ws://10.0.0.1:8081/tunnel",
      },
    });

    // A host with no sandbox profile still resolves and boots; the first
    // prompt explains what to add instead of the process failing at startup.
    // A leftover defaultProfile does not turn that into a boot error.
    //
    // Boot also survives settings-form writes the schema accepts but the host
    // cannot apply: since dsh 0.1.7 those persist into the profile patch the
    // Loader reads, so throwing on one would kill the row on the next restart.
    // Boot degrades instead, one warning per piece.
    const degraded = resolveBootConfig({
      defaultProfile: "missing",
      profiles: {
        standard: { backend: "docker" },
        broken: {
          backend: "docker",
          controlPlaneUrl: "not a WebSocket URL",
        },
      },
      idleMs: -1,
    });
    expect(degraded.warnings).toEqual([
      expect.stringContaining("ignoring sandbox profile broken"),
      "defaultProfile missing names no configured profile; using standard",
      "idleMs -1 must be positive; using 600000",
    ]);
    expect(Object.keys(degraded.config.profiles)).toEqual(["standard"]);
    expect(degraded.config.defaultProfile).toBe("standard");
    expect(degraded.config.idleMs).toBe(600000);
    for (const config of [
      { profiles: {} },
      {},
      { profiles: {}, defaultProfile: "standard" },
    ]) {
      // The schema hands back a volatile reference for the runtime fields;
      // readSetting is the value the host and the tests both see.
      expect(readSetting(configSchema(config).profiles)).toEqual({});
      const empty = resolveBootConfig(config).config;
      expect(empty.profiles).toEqual({});
      expect(empty.defaultProfile).toBeUndefined();
    }

    // A profile the host cannot apply drops with a warning naming the reason,
    // rather than failing the row: the settings form can save one.
    const unusable = resolveBootConfig({
      profiles: {
        old: { backend: "docker", controlPlaneUrl: "tcp://10.0.0.1:8081" },
      },
    });
    expect(unusable.warnings).toEqual([
      expect.stringContaining(
        "ignoring sandbox profile old, which the host cannot apply: " +
          "profile old: controlPlaneUrl must be a ws:// or wss:// URL",
      ),
    ]);
    expect(Object.keys(unusable.config.profiles)).toEqual([]);
  });

  it("falls back from a profile's timers to the top-level ones", () => {
    const resolved = resolveBootConfig({
      readyTimeoutMs: 900_000,
      profiles: {
        cluster: { backend: "kas", idleMs: 3_600_000 },
        pinned: { backend: "kas", readyTimeoutMs: 60_000 },
        hosted: hostedProfile,
      },
    }).config;
    expect(resolved.profiles.cluster).toMatchObject({
      readyTimeoutMs: 900_000,
      idleMs: 3_600_000,
    });
    expect(resolved.profiles.pinned).toMatchObject({ readyTimeoutMs: 60_000 });
    expect(resolved.profiles.pinned).not.toHaveProperty("idleMs");
    expect(resolved.profiles.hosted).toMatchObject({ readyTimeoutMs: 900_000 });

    // Unset everywhere, each backend keeps its own default.
    const defaults = resolveBootConfig({
      profiles: {
        hosted: hostedProfile,
      },
    }).config;
    expect(defaults.profiles.hosted).toMatchObject({ readyTimeoutMs: 600_000 });

    // A broken profile idle delay drops that profile alone at boot.
    const { config, warnings } = resolveBootConfig({
      profiles: {
        broken: { backend: "docker", idleMs: -1 },
        standard: { backend: "docker" },
      },
    });
    expect(Object.keys(config.profiles)).toEqual(["standard"]);
    expect(warnings).toEqual([
      expect.stringContaining("profile broken: idleMs must be positive"),
    ]);
  });

  it("takes a bare preview domain and refuses anything else", () => {
    const profiles = { standard: { backend: "docker" as const } };
    // No domain: previews are off and the listener does not start.
    expect(resolveBootConfig({ profiles }).config.preview).toEqual({
      domain: undefined,
      port: 8082,
      bind: "0.0.0.0",
    });
    expect(
      resolveBootConfig({ preview: { domain: "  " }, profiles }).config.preview,
    ).toEqual({ domain: undefined, port: 8082, bind: "0.0.0.0" });

    // A configured domain is normalized once, here: both sides match the
    // lowercased, trimmed spelling against the Host header.
    expect(
      resolveBootConfig({
        preview: {
          domain: " Sandbox.Example.COM ",
          port: 9000,
          bind: "127.0.0.1",
        },
        profiles,
      }).config.preview,
    ).toEqual({ domain: "sandbox.example.com", port: 9000, bind: "127.0.0.1" });

    // A scheme, a path, a wildcard, or an empty label would build host names
    // no browser ever sends, so boot fails rather than never matching.
    for (const domain of [
      "https://sandbox.example.com",
      "sandbox.example.com/previews",
      "*.example.com",
      "a..b",
      "sandbox example.com",
    ]) {
      expect(() =>
        resolveBootConfig({ preview: { domain }, profiles }),
      ).toThrow("must be a bare host");
    }
  });

  it("merges the deployment base under the row config", () => {
    const base = parseDeploymentSettings(
      `
sandboxManager:
  profiles:
    standard:
      backend: kas
      warmPool: dsh-yawn-universal
    hosted:
      backend: docker
      image: runner:base
  defaultProfile: hosted
  idleMs: 300000
`,
      "the test document",
    );

    const resolved = resolveBootConfig(
      {
        profiles: {
          // The deployment owns its profile names, so this same-name entry is
          // ignored; the other deployment profile stays.
          standard: { backend: "kas", warmPool: "dsh-team" },
          local: { backend: "docker" },
        },
        idleMs: 60_000,
      },
      base,
    ).config;
    expect(Object.keys(resolved.profiles).sort()).toEqual([
      "hosted",
      "local",
      "standard",
    ]);
    expect(resolved.profiles.standard).toMatchObject({
      backend: "kas",
      warmPool: "dsh-yawn-universal",
    });
    expect(resolved.profiles.hosted).toMatchObject({
      backend: "docker",
      image: "runner:base",
    });
    // Scalars the row config sets win; the ones it never mentions come from
    // the deployment.
    expect(resolved.defaultProfile).toBe("hosted");
    expect(resolved.idleMs).toBe(60_000);

    // The sandboxManager section is the runtime slice alone: a startup field
    // there never reaches boot resolution.
    const bootFields = parseDeploymentSettings(
      "sandboxManager:\n  workspace: /workspace/base\n  tunnel:\n    port: 9001\n",
    );
    const defaults = resolveBootConfig({}, bootFields).config;
    expect(defaults.workspace).toBe("/workspace/repository");
    expect(defaults.tunnel.port).toBe(8081);

    // A profile the deployment supplies but that the host cannot apply
    // degrades with a warning, exactly as a row-config profile does.
    const degraded = resolveBootConfig(
      {},
      {
        profiles: {
          broken: {
            backend: "docker",
            controlPlaneUrl: "tcp://10.0.0.1:8081",
          },
        },
      },
    );
    expect(degraded.warnings).toEqual([
      expect.stringContaining("ignoring sandbox profile broken"),
    ]);
    expect(Object.keys(degraded.config.profiles)).toEqual([]);
  });

  it("keeps the deployment's timers under a row config the schema validated", () => {
    const base = parseDeploymentSettings(
      "sandboxManager:\n  idleMs: 300000\n  expiresAfterMs: 86400000\n",
    );

    // The Loader validates the row config with the schema before the manager
    // sees it, so a schema default for a timer would be read as a page value
    // and hide the deployment's.
    const omitted = resolveBootConfig(configSchema({}), base).config;
    expect(omitted.idleMs).toBe(300_000);
    expect(omitted.expiresAfterMs).toBe(86_400_000);

    const set = resolveBootConfig(
      configSchema({ idleMs: 60_000, expiresAfterMs: 172_800_000 }),
      base,
    ).config;
    expect(set.idleMs).toBe(60_000);
    expect(set.expiresAfterMs).toBe(172_800_000);
  });

  it("reads the deployment base from its YAML document", () => {
    expect(parseDeploymentSettings(undefined)).toEqual({});
    expect(parseDeploymentSettings("  ")).toEqual({});
    expect(
      parseDeploymentSettings(
        "sandboxManager:\n  profiles:\n    standard:\n      backend: docker\n",
      ).profiles,
    ).toMatchObject({ standard: { backend: "docker" } });
    // JSON is YAML, so a document written either way reads the same.
    expect(
      parseDeploymentSettings(
        '{"sandboxManager":{"profiles":{"standard":{"backend":"docker"}}}}',
      ).profiles,
    ).toMatchObject({ standard: { backend: "docker" } });

    // The document is a chart-to-image contract and the image tag can lag the
    // chart, so sections this image does not know are ignored, not fatal.
    expect(parseDeploymentSettings("someFutureSection:\n  a: 1\n")).toEqual({});
    expect(
      parseDeploymentSettings(
        "someFutureSection:\n  a: 1\nsandboxManager:\n  profiles:\n    standard:\n      backend: docker\n",
      ).profiles,
    ).toMatchObject({ standard: { backend: "docker" } });

    // Operator configuration fails loudly: a silent empty base would look
    // like the sandbox profiles vanished.
    expect(() => parseDeploymentSettings("sandboxManager: [")).toThrow(
      "is not valid YAML",
    );
    expect(() => parseDeploymentSettings("- one")).toThrow(
      "must be a YAML mapping",
    );
    expect(() =>
      parseDeploymentSettings(
        '{"sandboxManager":{"profiles":{"x":{"backend":"nope"}}}}',
      ),
    ).toThrow("does not match the sandbox-manager settings");
  });
});
