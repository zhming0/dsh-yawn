import { describe, expect, it } from "vitest";

import {
  BACKEND_FIELDS,
  INTERNAL_PROFILE_FIELDS,
  effectiveTokenCredential,
  formTokenCredential,
  newTokenCredential,
  profileRemoveOps,
  profileFromDraft,
  profileSaveOps,
  profileWithStableTokenCredential,
  profileWithTokenCredential,
  tokenCredentialOwner,
  unlistedProfileFields,
} from "../../../src/client/sandbox/settings-shared.js";
import { workspacePlaceholder } from "../../../src/core/sandbox-platform.js";
import type { SandboxProfileOptionView } from "../../../src/sandbox/sandbox-settings-remote.js";

function profile(
  name: string,
  backend: string,
  fields: Record<string, string> = {},
): SandboxProfileOptionView {
  return { name, backend, fields, locked: false, idleMs: 60_000 };
}

describe("profile fields", () => {
  it("keeps the token credential out of the rendered form and card", () => {
    expect(
      (BACKEND_FIELDS.buildkite ?? []).some(
        (field) => field.key === "tokenCredential",
      ),
    ).toBe(false);
    expect(INTERNAL_PROFILE_FIELDS.has("tokenCredential")).toBe(true);
  });

  it("shows the platform workspace default as its placeholder", () => {
    expect(workspacePlaceholder("macos", "buildkite")).toBe(
      "/tmp/dsh-yawn/repository",
    );
    expect(workspacePlaceholder("macos", "docker")).toBe("default");
    expect(workspacePlaceholder("macos", "kas")).toBe("default");
    expect(workspacePlaceholder("linux", "buildkite")).toBe("default");
    expect(workspacePlaceholder(undefined)).toBe("default");
  });

  it("does not render Buildkite UUID overrides or a secret field", () => {
    const keys = (BACKEND_FIELDS.buildkite ?? []).map((field) => field.key);
    expect(keys).toEqual(expect.arrayContaining(["organization", "pipeline"]));
    expect(keys).not.toContain("organizationId");
    expect(keys).not.toContain("pipelineId");
    expect(keys).not.toContain("secretKey");
  });

  it("renders the profile platform select only for Buildkite", () => {
    for (const backend of ["docker", "kas"]) {
      expect(
        (BACKEND_FIELDS[backend] ?? []).some(
          (field) => field.key === "platform",
        ),
      ).toBe(false);
    }
    const platform = (BACKEND_FIELDS.buildkite ?? []).find(
      (field) => field.key === "platform",
    );
    expect(platform).toMatchObject({
      label: "Platform",
      kind: "select",
      optional: true,
    });
    expect(platform?.options).toEqual([
      { value: "", label: "Default (Linux)" },
      { value: "linux", label: "Linux" },
      { value: "macos", label: "macOS" },
      { value: "windows", label: "Windows" },
    ]);
  });
});

describe("unlistedProfileFields", () => {
  const initial = {
    name: "hosted",
    backend: "buildkite",
    fields: {
      organization: "acme",
      tokenCredential: "DSH_YAWN_BUILDKITE_HOSTED_TOKEN",
      handEdited: "keep-me",
    },
  };

  it("keeps hand-edited fields when the backend stays the same", () => {
    expect(unlistedProfileFields(initial, "buildkite", "buildkite")).toEqual({
      handEdited: "keep-me",
    });
  });

  it("drops the old backend's unlisted fields after a backend change", () => {
    expect(unlistedProfileFields(initial, "docker", "buildkite")).toEqual({});
  });

  it("drops platform from a profile whose backend cannot choose it", () => {
    expect(
      unlistedProfileFields(
        {
          name: "local",
          backend: "docker",
          fields: { platform: "macos", handEdited: "keep-me" },
        },
        "docker",
        "docker",
      ),
    ).toEqual({ handEdited: "keep-me" });
  });

  it("has nothing to preserve for a new profile", () => {
    expect(
      unlistedProfileFields(
        { name: "", backend: "docker", fields: {} },
        "docker",
        undefined,
      ),
    ).toEqual({});
  });
});

describe("effectiveTokenCredential", () => {
  it("derives the credential name for a Buildkite profile", () => {
    expect(effectiveTokenCredential("hosted", "buildkite", undefined)).toBe(
      "DSH_YAWN_BUILDKITE_HOSTED_TOKEN",
    );
  });

  it("keeps an explicit credential reference", () => {
    expect(
      effectiveTokenCredential(
        "renamed",
        "buildkite",
        "DSH_YAWN_BUILDKITE_ORIGINAL_TOKEN",
      ),
    ).toBe("DSH_YAWN_BUILDKITE_ORIGINAL_TOKEN");
  });

  it("has no token reference for a non-Buildkite backend", () => {
    expect(effectiveTokenCredential("standard", "docker", undefined)).toBe(
      undefined,
    );
  });

  it("keeps an explicit reference after a backend change", () => {
    expect(
      effectiveTokenCredential(
        "standard",
        "docker",
        "DSH_YAWN_BUILDKITE_ORIGINAL_TOKEN",
      ),
    ).toBe("DSH_YAWN_BUILDKITE_ORIGINAL_TOKEN");
  });
});

describe("profileWithStableTokenCredential", () => {
  const stableCredential = (
    profile: Parameters<typeof profileWithStableTokenCredential>[0],
    name: string,
    previous: string,
    backend = "buildkite",
  ) => profileWithStableTokenCredential(profile, name, previous, backend);

  it("pins the old credential name when a Buildkite profile is renamed", () => {
    expect(
      stableCredential({ backend: "buildkite" }, "large", "standard"),
    ).toEqual({
      backend: "buildkite",
      tokenCredential: "DSH_YAWN_BUILDKITE_STANDARD_TOKEN",
    });
  });

  it("keeps an explicit credential reference", () => {
    expect(
      stableCredential(
        {
          backend: "buildkite",
          tokenCredential: "DSH_YAWN_BUILDKITE_SHARED_TOKEN",
        },
        "large",
        "standard",
      ),
    ).toEqual({
      backend: "buildkite",
      tokenCredential: "DSH_YAWN_BUILDKITE_SHARED_TOKEN",
    });
  });

  it("does not pin a renamed profile of another backend", () => {
    expect(
      stableCredential({ backend: "docker" }, "large", "standard", "docker"),
    ).toEqual({ backend: "docker" });
  });

  it("leaves an unchanged legacy Buildkite profile on its derived name", () => {
    expect(
      stableCredential({ backend: "buildkite" }, "hosted", "hosted"),
    ).toEqual({ backend: "buildkite" });
  });

  it("pins the old name when a legacy profile switches backend", () => {
    expect(
      stableCredential({ backend: "docker" }, "hosted", "hosted", "buildkite"),
    ).toEqual({
      backend: "docker",
      tokenCredential: "DSH_YAWN_BUILDKITE_HOSTED_TOKEN",
    });
  });
});

describe("formTokenCredential", () => {
  const formCredential = (
    previous: string | undefined,
    name: string,
    backend: string,
  ) => formTokenCredential(previous, name, backend, undefined);

  it("shows no reference for a new profile", () => {
    expect(formCredential(undefined, "hosted", "buildkite")).toBe("");
  });

  it("resolves an existing profile's reference", () => {
    expect(formCredential("hosted", "hosted", "buildkite")).toBe(
      "DSH_YAWN_BUILDKITE_HOSTED_TOKEN",
    );
  });

  it("shows no reference for a non-Buildkite profile", () => {
    expect(formCredential("standard", "standard", "docker")).toBe("");
  });
});

describe("newTokenCredential", () => {
  it("generates an opaque, valid credential reference", () => {
    expect(newTokenCredential()).toMatch(
      /^DSH_YAWN_BUILDKITE_[0-9A-F]{32}_TOKEN$/,
    );
  });

  it("generates a different reference each time", () => {
    expect(newTokenCredential()).not.toBe(newTokenCredential());
  });
});

describe("profileWithTokenCredential", () => {
  const saveCredential = (
    profile: Parameters<typeof profileWithTokenCredential>[0],
    name: string,
    previous: string | undefined,
  ) => profileWithTokenCredential(profile, name, previous, undefined);

  it("gives a new Buildkite profile an opaque reference", () => {
    const saved = saveCredential({ backend: "buildkite" }, "hosted", undefined);
    expect(saved.tokenCredential).toMatch(
      /^DSH_YAWN_BUILDKITE_[0-9A-F]{32}_TOKEN$/,
    );
  });

  it("leaves a new non-Buildkite profile without one", () => {
    expect(
      saveCredential({ backend: "docker" }, "standard", undefined),
    ).toEqual({ backend: "docker" });
  });
});

describe("tokenCredentialOwner", () => {
  it("finds a profile whose derived name collides", () => {
    expect(
      tokenCredentialOwner(
        [profile("a-b", "buildkite"), profile("a_b", "buildkite")],
        "a_b",
        "DSH_YAWN_BUILDKITE_A_B_TOKEN",
      ),
    ).toBe("a-b");
  });

  it("finds a profile with an explicit reference", () => {
    expect(
      tokenCredentialOwner(
        [
          profile("standard", "docker", {
            tokenCredential: "DSH_YAWN_BUILDKITE_SHARED_TOKEN",
          }),
        ],
        "large",
        "DSH_YAWN_BUILDKITE_SHARED_TOKEN",
      ),
    ).toBe("standard");
  });

  it("ignores the profile being saved", () => {
    expect(
      tokenCredentialOwner(
        [profile("standard", "buildkite")],
        "standard",
        "DSH_YAWN_BUILDKITE_STANDARD_TOKEN",
      ),
    ).toBeUndefined();
  });

  it("reports no owner for a unique reference", () => {
    expect(
      tokenCredentialOwner(
        [profile("standard", "buildkite")],
        "large",
        "DSH_YAWN_BUILDKITE_LARGE_TOKEN",
      ),
    ).toBeUndefined();
  });
});

describe("profileSaveOps", () => {
  it("adds a new profile with one write", () => {
    expect(
      profileSaveOps("standard", { backend: "docker" }, undefined, false),
    ).toEqual([
      {
        op: "set",
        path: ["profiles", "standard"],
        value: { backend: "docker" },
      },
    ]);
  });

  it("renames in one write instead of leaving both names behind", () => {
    expect(
      profileSaveOps("large", { backend: "docker" }, "standard", false),
    ).toEqual([
      { op: "set", path: ["profiles", "large"], value: { backend: "docker" } },
      { op: "unset", path: ["profiles", "standard"] },
    ]);
  });

  it("moves a default selection to the new name", () => {
    expect(
      profileSaveOps("large", { backend: "docker" }, "standard", true),
    ).toEqual([
      { op: "set", path: ["profiles", "large"], value: { backend: "docker" } },
      { op: "unset", path: ["profiles", "standard"] },
      { op: "set", path: ["defaultProfile"], value: "large" },
    ]);
  });

  it("edits a profile in place without unsetting it", () => {
    expect(
      profileSaveOps("standard", { backend: "docker" }, "standard", false),
    ).toEqual([
      {
        op: "set",
        path: ["profiles", "standard"],
        value: { backend: "docker" },
      },
    ]);
  });
});

describe("profileRemoveOps", () => {
  it("removes a profile", () => {
    expect(profileRemoveOps("standard", false)).toEqual([
      { op: "unset", path: ["profiles", "standard"] },
    ]);
  });

  it("clears the default selection the profile owned", () => {
    expect(profileRemoveOps("standard", true)).toEqual([
      { op: "unset", path: ["profiles", "standard"] },
      { op: "unset", path: ["defaultProfile"] },
    ]);
  });
});

describe("profileFromDraft", () => {
  it("leaves an untouched Docker default out of the saved profile", () => {
    expect(
      profileFromDraft(
        {
          name: "standard",
          backend: "docker",
          fields: {
            image: "custom:image",
            controlPlaneUrl: "ws://host.docker.internal:8081/tunnel",
          },
        },
        false,
      ),
    ).toEqual({ backend: "docker", image: "custom:image" });
  });

  it("saves an explicitly entered Docker URL as an override", () => {
    expect(
      profileFromDraft(
        {
          name: "standard",
          backend: "docker",
          fields: {
            image: "custom:image",
            controlPlaneUrl: "ws://10.0.0.1:8081/tunnel",
          },
        },
        true,
      ),
    ).toEqual({
      backend: "docker",
      image: "custom:image",
      controlPlaneUrl: "ws://10.0.0.1:8081/tunnel",
    });
  });

  it("always saves Buildkite's generated control plane URL", () => {
    expect(
      profileFromDraft(
        {
          name: "hosted",
          backend: "buildkite",
          fields: {
            organization: "acme",
            pipeline: "dsh-yawn",
            controlPlaneUrl: "wss://dsh.example.com/tunnel",
            readyTimeoutMs: "10",
          },
        },
        false,
      ),
    ).toEqual({
      backend: "buildkite",
      organization: "acme",
      pipeline: "dsh-yawn",
      controlPlaneUrl: "wss://dsh.example.com/tunnel",
      readyTimeoutMs: 600_000,
    });
  });
});
