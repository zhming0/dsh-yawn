---
name: dsh-yawn-release
description: Cut and publish a DSH Yawn release through Buildkite
---

# Release DSH Yawn

Releases are cut from `main` by the `dsh-yawn` Buildkite pipeline (org `zhming0`). Each passing `main` build waits at a manual `:rocket: Release` block.

## Cut the release

1. Open the latest passing `main` build at https://buildkite.com/zhming0/dsh-yawn.
2. Check the changes since the last release. If any requires an install or configuration change, make sure `UPGRADING.md` on `main` has a section for it under `## Unreleased`; the release tag includes only what is already on `main`.
3. Unblock `:rocket: Release` (UI, API, or Buildkite MCP: `list_builds` → `list_jobs` → `unblock_job`). Unblocking uploads `.buildkite/pipeline.release.yml`.
4. Wait for the release pipeline to finish.
5. Get the version from the new GitHub release.
6. If `UPGRADING.md` has an `## Unreleased` section, rename that heading to `## <version>` and open a PR on `main`. Merge it before the next release. The release note links to the change heading, so the tag's copy still works.

The release pipeline commits nothing, so `main` does not change during the release. Do not tag or create the GitHub release by hand; the pipeline owns both. The version heading is the separate follow-up PR above.

## Write the release note

The pipeline writes the base note: the generated change list, images, the sandbox-pool pin, and the full-changelog link. Keep the generated list and full-changelog link.

Write highlights about the release, not its pull requests. Add a bullet when the release:

- upgrades dsh — name the version;
- adds a capability or changes behavior users will reach for;
- fixes several things in one area — name the area, not each fix.

Breaking changes and their migration steps live in `UPGRADING.md`. A breaking change always gets an `[!IMPORTANT]` block in the release note that says what to do and links to its `UPGRADING.md` section at the release tag. The generated note also links to `UPGRADING.md` as a whole.

Skip highlights when the release only has refactors, CI, docs, or routine dependency bumps. A single small fix is not a highlight, however visible: it is already in `## What's Changed`.

Each bullet is one line: an emoji and the user-visible result, with no adjectives, no "now you can", and no PR title. One or two bullets is normal; three is the maximum.

Put the highlight at the top of the note, above `## What's Changed`, as a GitHub alert:

> [!NOTE]
> **✨ Highlights**
> - ⬆️ Upgraded dsh to 0.2.2-rc.2.
> - 🛠️ Stability fixes for sandbox startup, setup errors, and sandbox profiles.

Use `[!IMPORTANT]` instead for a breaking change:

> [!IMPORTANT]
> **⚠️ Breaking**
> - 🔐 `oidc.enabled` is removed; set `auth.mode: oidc` instead. [Upgrade guide](https://github.com/zhming0/dsh-yawn/blob/<version>/UPGRADING.md#built-in-sign-in-replaces-the-launch-token)

To prepend it to the pipeline's note:

```bash
VERSION=<version>
gh release view "$VERSION" --repo zhming0/dsh-yawn --json body --jq .body > base-notes.md
{
  cat <<'EOF'
> [!NOTE]
> **✨ Highlights**
> - 🧩 ...
EOF
  echo
  cat base-notes.md
} > notes.md
gh release edit "$VERSION" --repo zhming0/dsh-yawn --notes-file notes.md
```

Do not add any other prose above the generated note.

## Verify

```bash
gh release view <version> --repo zhming0/dsh-yawn
docker manifest inspect ghcr.io/zhming0/dsh-yawn-control-plane:<version>
docker manifest inspect ghcr.io/zhming0/dsh-yawn-runner:<version>
helm show chart oci://ghcr.io/zhming0/charts/dsh-yawn --version <version>
```

Report the release URL. If the pipeline fails, read the failing log before retrying; a retry reuses the same version.
