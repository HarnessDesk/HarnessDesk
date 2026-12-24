# Cutting a release

A release is cut **by hand, on a Mac that holds the signing identity** — not
by `.github/workflows/release.yml`. That workflow exists, is
`workflow_dispatch`-only, and **has run once**:
[run 34928000550](https://github.com/HarnessDesk/HarnessDesk/actions/runs/34928000550)
(2026-09-15) got through checkout, build, and typecheck, then hit two steps
that found nothing to work with and said so — *Import signing certificate*
printed `No MAC_CERTIFICATE_P12 configured. This build will be unsigned.`
and exited 0 (it skips rather than fails when the cert secret is absent),
and *Choose the notarization credentials* printed `No notarization
credentials configured; this build will not be notarized.`, every one of
`APPLE_API_KEY`/`APPLE_API_KEY_ID`/`APPLE_API_ISSUER`/`APPLE_ID`/
`APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID` empty in its own env dump. The
run then correctly refused at *Build signed app* — `A publishing run needs
MAC_CERTIFICATE_P12. Refusing to publish an unsigned build.` The repository
still carries none of the Actions secrets any of that needs
(`gh api repos/HarnessDesk/HarnessDesk/actions/secrets` reports
`total_count: 0`), so today it is **dormant, not decommissioned**: a second
publish path with its own generated-notes, runner-only version flow, that
reactivates once it has **both** a signing credential pair
(`MAC_CERTIFICATE_P12` + `MAC_CERTIFICATE_PASSWORD`) **and** one complete
notarization credential set (`APPLE_API_KEY`/`_ID`/`_ISSUER`, or
`APPLE_ID`/`APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID`) — adding the
certificate alone would only carry a run as far as `dist:notarized`'s own
preflight, which refuses for the same reason
`packages/desktop/script/preflight-notarize.mjs` refuses below. Don't add any of these without first reconciling the two
paths — until then, this document is the one that actually runs, and the
recipe below is manual because that workflow's own guards keep it from
being anything else.

It works locally because the login keychain holds the Developer ID
Application identity and the notarization credentials sit in the
environment. `node script/release.mjs` does the mechanical half of what
follows; the rest is judgment, done here in order.

Before starting, confirm the signing side is actually ready:

```
node packages/desktop/script/preflight-notarize.mjs
```

It prints one line and never reveals a value. If it refuses, stop — nothing
below will get further than the first `-c.mac.notarize=true`.

---

## Prepare the release on development

The Lead pushes approved changes directly to `development`, one commit per
change, without a per-change pull request. Each push runs core CI and the
bounded browser selection reached by its full before-to-HEAD change. It uses
development's last full-run impact map first, then main's, then legacy
`ui-impact-map-<sha>` entries. Files read by specs select their readers beside
the UI source's mapped reach. A differing map environment keeps the four-shard
cap: recorded per-file reach ranks first, then the cap fills, and the summary
names the mismatch and deferred specs. Other stale map evidence also ranks a
conservative capped sample. An unknown or unfetchable range (including a missing
or all-zero before), no map when needed, an unreadable input graph, or an
unresolvable read runs every browser spec without the cap, with the bounded
theme matrix. Native smoke stays full-tier only. Every development push has
its own commit-keyed concurrency group, preserving earlier running and pending
ranges. The nightly full dispatch has a separate group, so landings cannot
cancel it. Close the changelog gap and bump the version there before opening
the release pull request from `development` into `main`. That pull request runs full CI and lands
with a merge commit to preserve the changes' own commits. Every merge into
`main` is a release; cut the release from that merged result.

## 1. Close the CHANGELOG gap

```
node script/release.mjs gap
```

lists every commit since the last `v*` tag. `CHANGELOG.md`'s `## Unreleased`
section is the view for someone deciding whether to update — check each
commit against it. Not every commit earns a line (a refactor, a build-config
tidy, or a documentation move is real work and not news to a person weighing
an upgrade), but a genuine user-facing change with no matching bullet is a
gap, and gaps are common: the 0.2.2 release found eight commits with no entry
at all, including a whole redesign and three real bug fixes. Nobody writes
the changelog line at merge time by default here — closing this gap is
release work, every time, not a one-off cleanup.

Write entries in the project's own voice: specific, present-tense, naming
what a person will actually see change, not what the commit refactored to
get there. Read a few recent entries in `CHANGELOG.md` before writing new
ones — the voice is part of what ships.

Rename the section and add an opening paragraph once the gap is closed:

```diff
-## Unreleased
+## 0.2.3 — 2026-09-24
+
+One sentence naming the headline change, then what it took to get there.
```

Do **not** leave a fresh empty `## Unreleased` header behind — one only
reappears once the next commit actually lands after this release.

## 2. Bump the versions

```
node script/release.mjs next              # print it, change nothing
node script/release.mjs bump              # the next beta: 0.8.0-beta.1 -> 0.8.0-beta.2
node script/release.mjs bump stable       # finish the beta: 0.8.0-beta.2 -> 0.8.0
node script/release.mjs bump <version>    # or name it: patch, minor, major, 0.9.0-beta.1
```

The number is counted from the published `v*` tags. A version that is already
published, or that installs could not move forward to, is refused.

Run this on `development` before opening the release PR. It bumps exactly two
`package.json` files — the root and
`packages/desktop/package.json` — and rewrites the `DOWNLOAD` constant in
`packages/ui/site-demo/fake-host.ts` to point at the new arm64 DMG. A beta
leaves that link on the last finished release: the website does not offer betas.

Nothing else moves. Every other `packages/*/package.json` stays at whatever
it says by convention and is not the app's version; neither is `store.ts`'s
`clientVersion` (the wire protocol's own version) nor `claude-acp`'s
`VERSION` (the bridge's). Bumping those would be changing a different
number that happens to look similar.

## 3. Verify, PR, merge

```
TMPDIR=/tmp pnpm verify
```

bare, unpiped — piping through `tail`/`grep` hides a red exit status, which
has shipped a red `verify` before. A short `TMPDIR` avoids a real trap: the
default can produce a unix socket path in a test fixture that overruns
macOS's 104-byte `sun_path` limit and crashes the runtime rather than failing
the test cleanly.

Open the release PR from `development` into `main`, wait for CI, and land it
through `node script/land-safe.mjs <pr> --head <sha> --method merge
[--repo owner/name]`, where `<sha>` is the full commit that
was reviewed. It refuses (exit 2, saying why) unless the PR is still at that
commit, so a push after the approving review is never merged unreviewed; that
same commit is what it hands to the merge. `--any-head` instead lands whatever
head is green now and says so in a warning; naming neither is an error. The
script reads check-runs for the PR's head SHA, requires `Build, typecheck, test`, `UI system browser integration`
and `UI system native integration` to have completed successfully. It also
requires the newest `CI tier: full` check to have succeeded in the same workflow
check suite as those required checks. An ordinary pull request's bounded run
checks core CI only; browser shards, server-facing browser specs and native
smoke are intentionally skipped. Local `pnpm check:push` still selects reached
and edited browser specs, listed in the CI summary. Development pushes also
run that bounded browser selection; nightly dispatches provide full coverage.
Bounded success cannot land through `land-safe`. The `development` release PR always runs full CI; `batch/` heads and
`full-ci` (which starts a new full run) remain full-tier options. Manual dispatches
and pushes to `main` also run the full suite. The script checks
that both the head and base branch tip stayed put
before it asks GitHub to merge that exact head. `--method merge` is allowed
only for a `development` head; the default `--method squash` keeps the existing
behavior for other changes. This avoids the stale result `gh pr checks` can show immediately after a push. Use it for merges
from the command line. The app's `pr_merge` uses the same CI proof rules for
this repository and selects a merge commit for a release. With the script, use
`--dry-run` to print the decision without merging. Exit 4 means the merge was
requested but is not yet confirmed. Read the PR's state and merge commit
separately before continuing; rerunning land-safe refuses an already merged
PR. A single failed
job that reproduces the exact "document default font-size" signature this
codebase has fought before (the measured number matches the browser's
default rather than the app's own, with the element's box sized correctly
either way) is worth one re-run before treating it as real — CI here has
shown that flake more than once on a cold runner. Anything else, treat as
real.

Post every review round to its PR with `node script/post-review.mjs <pr>
--round <n> --by "<model effort>" [--file <result.md>]` (or pipe the result
on stdin). Use `--fixes <file>` (for example, `--fixes fixes.md`) for the
follow-up comment, and name the commit that contains each fix so the review
trail stays tied to the code.
The script signs and sanitizes review text, refuses any remaining private
paths, real email addresses or credential shapes (it reuses the detector in
`script/check-secrets.mjs`, and reports a credential by line and label only,
never the value), and supports `--dry-run` to inspect the body and command
before posting.

It is a safety net on top of a human read, not a replacement for one. It also
checks an opaque high-entropy token on a line by itself and an existing
secret-named field followed immediately by a value on the next line. Exact
40- and 64-character hexadecimal lines in longer text are exempt from the
new line check because they commonly represent hashes; secrets of those
shapes can pass it. The existing whole-body check still applies. Generated
identifiers or ordinary words after strong field names can be refused; review
and reword or use a placeholder when appropriate.

Known limits include arbitrary inline opaque tokens and multiline blocks,
lowercase prose-like values after weak keys (token, session id), values under
four characters, unrecognized abbreviated or non-English field names,
look-alike characters and bespoke encodings. Names and handles, and private
repository, host or customer names, are not machine-checked. The poster reads
the text before posting.

**Prove the merge changed nothing**, so the build below doesn't have to wait
on CI to finish before it can start:

```
git rev-parse <branch-sha>^{tree}
git rev-parse origin/main^{tree}
```

Equal trees mean the merge commit changed no bytes — what CI is checking and
what you're about to build and sign are the same tree.

After the release PR is merged, use its merged result on `main` for all build,
signing, tagging and publishing steps that follow.

## 4. Build, sign, and notarize

Build from a fresh worktree of the merge commit, never from a checkout that
has been used for anything else:

```
git fetch origin
git worktree add --detach ../harnessdesk-release-<version> <the merge commit>
cd ../harnessdesk-release-<version>
pnpm install --frozen-lockfile
pnpm build
test -f packages/ui/dist/index.html && echo "interface built"
```

0.7.1 is why. Its build ran `pnpm install` without `pnpm build`, so
`packages/ui/dist` did not exist, and electron-builder silently leaves out an
`extraResources` source that is missing. The app was signed, notarized,
stapled, passed every check in step 5 and was published, and opened to
"HarnessDesk is incomplete". A fresh worktree means the build holds the
merge commit's bytes and nothing left over from another branch; `pnpm build`
(not `build:node`, which builds everything except the interface) is what makes
`packages/ui/dist`. `packages/desktop/script/before-pack.mjs` now refuses to
pack when any `extraResources` source is missing or empty, or when
`packages/ui/dist` has no `index.html`, but the line above costs nothing and
says so before twenty minutes of signing do.

Every command from here to the end runs from the root of that worktree.

Inspect `packages/desktop/release` and move previous-release artifacts and old
checksums out of it. The directory must contain only artifacts for this
release; stapling refuses a DMG absent from the new manifest. (In a fresh
worktree it does not exist yet.)

```
pnpm --dir packages/desktop run dist:notarized
```

runs the preflight check, `electron-builder --mac --publish never
-c.mac.notarize=true` for both `arm64` and `x64`, then staples each DMG.
pnpm installs the agent SDK's native binary for the build machine only, so
`beforePack` stages the target's under `packages/desktop/.agent-sdk` before
each architecture is packed: it copies the installed package when it matches,
and otherwise downloads it from the npm registry and checks it against the
integrity in `pnpm-lock.yaml`. The packaged smoke in step 5 fails an app whose
agent binary is not its own architecture's.

Roughly 20–30 minutes end to end, two notarization round trips with Apple.
No password prompt: the identity and credentials are already in the
keychain, found by `preflight-notarize.mjs` before the build starts.

Use `pnpm --dir`, not `cd packages/desktop &&` — the next two steps run
`node script/release.mjs ...` from the repository root, and a plain `cd`
here leaves the shell in `packages/desktop` for whatever runs next: the
`script/release.mjs` in step 5 resolves one `packages/desktop` too deep
(`MODULE_NOT_FOUND`), and so does every upload path in step 6.

Stapling invalidates the DMGs' own blockmaps, and the script deletes them —
only the `.zip.blockmap` files (which the in-app updater reads) survive.
`latest-mac.yml` is repaired afterward to match the stapled bytes.

## 5. Checksum, verify, then start what you're about to ship

```
node script/release.mjs checksums
node script/release.mjs verify-artifacts
node script/release.mjs smoke-artifacts
```

`checksums` must run **after** stapling — a checksum taken before would
describe bytes that no longer exist. `verify-artifacts` re-runs the same
three checks a downloader is told to run in the release notes
(`shasum -c`, `xcrun stapler validate`, `spctl --assess`) and fails loudly on
the first artifact that doesn't say `Notarized Developer ID`. Don't skip
this because the build log said `notarization successful` — this is the
independent check a person clicking the DMG will actually run. It then mounts
each DMG read-only and requires the app inside to carry
`Contents/Resources/ui/index.html` and to say, in its `Info.plist`'s
`CFBundleShortVersionString`, the version `packages/desktop/package.json`
says, before the iOS helper checks below. The app's `app.asar` may hold only
`electron`, `node_modules` and `package.json`: anything else means
electron-builder packed the folder rather than the app, which is how the first
0.8.0-beta.1 build grew by 250 MB. Compare the download sizes with the last
release's too. Every file in the app must be readable by everyone, because an
update leaves the app to root; `packages/desktop/script/after-pack.mjs` sees to
that before signing, and the packaged smoke checks it as well. The ZIPs are
checked the same way, because the ZIP is what an update installs.

`verify-artifacts` proves the artifacts are signed and notarized, not that the
app runs: 0.7.1 passed every one of those checks. `smoke-artifacts` is the
launch gate. It mounts each DMG read-only and runs
`packages/desktop/script/smoke-packaged.mjs` against the `HarnessDesk.app`
inside it — the app boots with a throwaway home, and the smoke reads the agent
catalogue through the real renderer, runs the bundled command line and probes
the Lead's Node. The first launch of a freshly signed app can sit in
Gatekeeper's scan for minutes, so allow it. On Apple silicon the x64 DMG runs
under Rosetta, which translates each x86_64 binary on its first launch from
the new volume — 9.1s measured for the bundled Lead Node, against the Lead
probe's 10s — so the smoke starts the Lead Node and the iOS helper once, with
two minutes to spare, before it times them, and prints how long that took. **Nothing is published until
`smoke-artifacts` passes.**

A DMG this Mac cannot run — the x64 one on an Apple-silicon Mac without
Rosetta (`softwareupdate --install-rosetta`) — is not smoked, and the summary
names it as `NOT SMOKED: <dmg> (<reason>)`. That fails the command: an
artifact nobody started is not proven to start. Smoke it on a Mac that can run
it, or, deciding that the other architecture's pass is enough, rerun with
`node script/release.mjs smoke-artifacts --allow-skip`, which passes with the
same `NOT SMOKED` line printed. A failed smoke, or no DMG smoked at all, fails
it either way.

After each smoke — passed, failed or interrupted — anything still running from
the mounted volume is stopped before it is detached: SIGTERM, up to ten
seconds, then SIGKILL, with each process printed. A process is matched by the
path it was started from being under that mount, never by name, so an installed
HarnessDesk is never touched. The smoke itself does the same for its bundle,
and fails if the app relaunched itself after an uncaught exception
(`packages/desktop/electron/crash-policy.mjs`), printing the crash the shell recorded in the
smoke's throwaway home: the 0.7.1 x64 smoke passed every check and then left a
HarnessDesk running with the smoke's own arguments, holding its volume.

Ctrl-C (SIGINT) or SIGTERM stops the running smoke and the app it launched,
detaches the volume and exits non-zero. If a run was killed outright and left
a volume behind, `hdiutil info` lists it (its mount point is a `.smoke-*` or
`.verify-ios-*` folder under `packages/desktop/release`); quit any HarnessDesk
still running from it, then `hdiutil detach <mount point>` (add `-force` if
it refuses) and remove the empty folder.

## 6. Write the release notes and publish

Hand-written, not `generate_release_notes: true` — a machine list of commit
titles is not the same document as `CHANGELOG.md`'s curated summary, and the
two have drifted before. Read a recent release
([v0.2.0](https://github.com/HarnessDesk/HarnessDesk/releases/tag/v0.2.0) is
a good template) for the shape: an opening paragraph shared with the
CHANGELOG entry, a downloads table, five or six highlighted changes (not the
full list — that's what the CHANGELOG link is for), and the verification
block from step 5.

```
gh release create v<version> \
  --draft \
  --target <the merge commit> \
  --title "HarnessDesk <version>" \
  --notes-file <notes.md> \
  packages/desktop/release/HarnessDesk-<version>-arm64.dmg \
  packages/desktop/release/HarnessDesk-<version>-x64.dmg \
  packages/desktop/release/HarnessDesk-<version>-arm64.zip \
  packages/desktop/release/HarnessDesk-<version>-x64.zip \
  packages/desktop/release/HarnessDesk-<version>-arm64.zip.blockmap \
  packages/desktop/release/HarnessDesk-<version>-x64.zip.blockmap \
  packages/desktop/release/latest-mac.yml \
  packages/desktop/release/SHA256SUMS.txt
```

`--target` is the merge commit, not a branch — the tag is what a clone
actually gets. No separate `git tag` step: `gh release create` cuts the tag
at publish time, at exactly that commit.

The release starts as a draft, which no installed app sees. Download one DMG
from the draft and check it against `SHA256SUMS.txt` before anyone else can:

```
gh release download v<version> --repo HarnessDesk/HarnessDesk --dir ../draft-check \
  --pattern '*-arm64.dmg' --pattern SHA256SUMS.txt
(cd ../draft-check && grep 'arm64.dmg$' SHA256SUMS.txt | shasum -a 256 -c)
rm -r ../draft-check
```

Only the downloaded DMG's line is checked, and it must say `OK`. A draft is
visible only to an authenticated `gh` with push access to the repository,
which finds it by the tag it will get; if `gh` answers `release not found`,
`gh release list --repo HarnessDesk/HarnessDesk` shows whether the draft
exists.

That proves the uploaded bytes are the ones step 5 verified and smoked. Then
publish it, and confirm GitHub now names it as the latest release:

```
gh release edit v<version> --draft=false --latest
gh api repos/HarnessDesk/HarnessDesk/releases/latest --jq .tag_name
```

The second command must print `v<version>`: that endpoint is what installed
apps update from.

### A beta

A beta is versioned `X.Y.Z-beta.N` (`node script/release.mjs bump`)
and goes through every step above, with the same gates. Only the last command
differs: publish it as a prerelease, and leave the latest release where it is.

```
gh release edit v<version> --draft=false --prerelease --latest=false
gh api repos/HarnessDesk/HarnessDesk/releases/latest --jq .tag_name
```

The second command must still print the last finished release. A beta reaches
only an install whose **Settings › General › Updates to get** is Beta, or that
was installed from a beta (`packages/desktop/electron/update-lines.mjs`). It is
offered the highest version published, beta or finished, so a repair to the
finished line does not hide a beta. The site's download links stay on the
finished release.

A beta is cut from the commit of `development` whose full CI run passed, not
from a merge into `main`; `--target` names that commit. Every merge into `main`
is still a finished release. A repair to the finished line is made on a branch
from its tag, merged into `main`, released, and then merged into `development`.

To withdraw a beta, delete its `latest-mac.yml` from the release and publish the
next one: installs skip a version with no update file.

**Never paste the raw `dist:notarized` build log anywhere public.** It
prints the signing identity's organization name in the `electron-builder`
"signing" line, and that name should not appear in a PR, an issue, or a
release note.

## If a published release is broken

Installed apps update through electron-updater's `github` provider, which
reads the latest release that is not a prerelease. So the first move, before
anything else, is to take the release out of that path:

```
gh release edit v<version> --prerelease --latest=false
```

That stops auto-update from offering it on the finished line at once, and every
download link keeps working, so a page or a post that points at it does not
break. An install on the beta line reads the list of releases instead, so take
the update file away as well; the re-upload below puts it back:

```
gh release delete-asset v<version> latest-mac.yml --yes
```

It does nothing for anyone who already installed the broken build, and
neither does anything that follows: auto-update never moves an install back to
an older version, whose build would refuse the newer session database. A build
like 0.7.1 quits at the missing-interface check in
`packages/desktop/electron/main.mjs` before `attachAppUpdates` ever runs, and
even an app that does run its updater would not be offered the same version
it already has. They have to download again by hand, so say so wherever the
release was announced.

Which repair to make follows from who has it. When the broken build was public
only briefly and few if any people installed it, rebuild and re-upload the
same version, below. When people are likely to have it installed and the
broken app can still run its updater, cut a new patch version through the
whole recipe instead — that is the only thing their updater will offer them —
and leave this release as a prerelease. To re-upload:

1. Move the bad artifacts out of `packages/desktop/release`, so nothing from
   them can be uploaded again by mistake.
2. Rebuild from step 4, in a fresh worktree of the same merge commit, and run
   all of step 5 — `smoke-artifacts` included — on the new artifacts.
3. Replace all eight assets on the same release:

   ```
   gh release upload v<version> --clobber \
     packages/desktop/release/HarnessDesk-<version>-arm64.dmg \
     packages/desktop/release/HarnessDesk-<version>-x64.dmg \
     packages/desktop/release/HarnessDesk-<version>-arm64.zip \
     packages/desktop/release/HarnessDesk-<version>-x64.zip \
     packages/desktop/release/HarnessDesk-<version>-arm64.zip.blockmap \
     packages/desktop/release/HarnessDesk-<version>-x64.zip.blockmap \
     packages/desktop/release/latest-mac.yml \
     packages/desktop/release/SHA256SUMS.txt
   ```

4. Fix the verification block in the release notes: the checksums changed
   with the rebuild (`gh release edit v<version> --notes-file <notes.md>`).
5. Download one DMG and check it against `SHA256SUMS.txt`, as in step 6, then
   put the release back in the update path:

   ```
   gh release edit v<version> --prerelease=false --latest
   gh api repos/HarnessDesk/HarnessDesk/releases/latest --jq .tag_name
   ```

---

## What NOT to script

Steps 1, 3, and 6 stay manual (or an agent's, reading this document) on
purpose. A changelog entry written to satisfy a template reads like one;
deciding a CI failure is a known flake instead of a real regression is
exactly the judgment a blind retry-on-red policy would remove; and release
notes generated from commit titles are a different, worse document than the
one `CHANGELOG.md` already curated. `script/release.mjs` automates the parts
that are pure mechanics and worth getting byte-identical every run —
nothing more.


## Native simulator helper

`build:node` ends by building `hd-ios-control` from
`packages/cordis-host/native/ios-control`. Non-macOS hosts skip it; source builds
without full Xcode warn and stay usable. Packaging requires a successful build
for its selected architecture. `packages/desktop/script/before-pack.mjs` also preserves the
existing pinned Lead runtime preparation. `HARNESSDESK_NO_DOWNLOADS=1` refuses
packing if that verified Lead cache is absent. Last, it refuses packing when any
`build.extraResources` source, with the target platform's own `build.mac` or
`build.win` entries, is missing or an empty directory, holds none of
the literal paths its `filter` names, or when `packages/ui/dist` has no
`index.html` (step 4 says why).

The resource is `Contents/Resources/native/ios/hd-ios-control`, listed in
`build.mac.binaries` so the normal release signs it with the app identity and
hardened runtime. Apple frameworks are loaded from installed Xcode, never copied.
The packaged smoke, after checking that the interface is bundled, requires that
resource to be the only helper in the bundle, then runs its `--version` without a simulator. The unsigned uniqueness
check is shared with release verification; smoke adds no iOS signing or team check.
`verify-artifacts` mounts each validated DMG read-only and, after the interface
and version checks of step 5, checks the helper's
architecture, nested signature, matching signing team and hardened-runtime flag,
then executes its `--probe` when both installed Xcode simulator frameworks have
a compatible slice: `x86_64` for the x64 helper, or `arm64`/`arm64e` for arm64.
The arm64 probe is mandatory; missing or incompatible frameworks fail verification.

On the release machine, inspect each artifact's helper architecture with `lipo`,
verify its nested signature with `codesign --verify --strict`, and test dynamic
framework loading and simulator input from the signed, notarized app. The ad-hoc
`pack` and `smoke` checks do not establish Developer ID or notarized compatibility.
No library-validation exception is added for this helper.

The release verification machine must have Xcode 27 or newer selected in
Settings › Locations › Command Line Tools. With an Apple-silicon-only Xcode,
the x64 probe is skipped with the helper and framework architectures printed,
because an Intel process cannot load those frameworks even under Rosetta. When
the frameworks include x86_64, the x64 probe runs and requires Rosetta on Apple
silicon. All architecture, signature, signing-team, hardened-runtime and helper
uniqueness checks still run for both artifacts. Artifact verification checks
that the signed resource is the only helper in the bundle. If detach fails,
verification retries once and retains the mount rather than removing a mounted
volume; detach the reported verification mount before removing its empty folder.

## Windows build (unsigned)

The Windows app is an unsigned NSIS installer for x64,
`HarnessDesk-<version>-x64-setup.exe`, installed per user with a choice of
folder. It is not part of a release: `release.yml` and this document publish
macOS only, and the updater stays off on Windows (`FEED_PLATFORMS` in
`packages/desktop/electron/app-updates.mjs`) until a release carries a Windows
feed.

`.github/workflows/windows.yml` builds it on `windows-latest` when the shell,
the host or another package the desk runs on its way to a window changes, and
on demand, then runs
`packages/desktop/script/smoke-windows-linux.mjs` against the packed app: the desk
starts, a project opens, a conversation on a scripted agent answers and shows
in the transcript, a setting changes, Settings › Mobile pairs a simulated
phone over the network address, and the macOS-only features say they are off.
The run's `harnessdesk-windows-x64` artifact holds the installer and the smoke
record.

It builds on Windows because pnpm installs only the host platform's copy of
each agent SDK's native binary. On a Mac,
`pnpm --filter @harnessdesk/desktop run pack:win` cross-packs a
`release/win-unpacked` folder in under a minute without wine, which is enough
to check the layout, but that app carries no Windows agent binary. On Windows,
`pnpm --filter @harnessdesk/desktop run dist:win` makes the installer.

`beforePack` fetches the pinned Node `win-x64` zip, checks its SHA-256 against
`LEAD_NODE.sha256.win32.x64`, and keeps `node.exe` and `LICENSE` in
`.lead-node/win32-x64`, packed as `resources\lead-node\node.exe`. The macOS
helpers are not built or packed.

**SmartScreen.** An unsigned installer meets *Windows protected your PC*: choose
**More info**, then **Run anyway**. Expect that on every new build until it is
signed.

**Off on Windows, and why.** Computer use, the phone's view of this computer's
apps and the iOS simulator need macOS helpers, and the host reports them
unavailable with the reason. Keeping agents running in the menu bar is a macOS
convention; on Windows closing the last window quits. The command-line
launcher and the client door it talks to are not offered, because the door's
access check relies on POSIX file ownership. For the same reason the tool
gateway does not listen (`toolGatewayListens` in
`packages/server/src/tool-gateway.ts`), so agents run without the desk's own
tools, as they do when the tool bridge is missing; Codex's in-process tools
are unaffected. Git steering's stand-ins are POSIX shell scripts, which Windows
does not run from `PATH`, so it does not apply there. Notarization is macOS's.

**A signed Windows release would still need** an Authenticode code-signing
certificate (or a cloud signing service) wired into electron-builder's `win`
signing options, a release step that builds on Windows and publishes the
installer with its `latest.yml` and blockmap, and then `win32` added to
`FEED_PLATFORMS` so the updater offers it.

## Linux build (unsigned)

The Linux app is an unsigned `.deb` for x64, `HarnessDesk-<version>-amd64.deb`.
It installs to `/opt/HarnessDesk`, puts `harnessdesk` on the `PATH`, adds a
desktop entry that opens `harnessdesk://` links, and on Ubuntu 24.04 and later
installs the AppArmor profile Electron's sandbox needs there. Like the Windows
build, it is not part of a release, and the updater stays off on Linux
(`FEED_PLATFORMS`) until a release carries a Linux feed.

`.github/workflows/linux.yml` builds it on `ubuntu-24.04` on the same changes
as the Windows workflow, and on demand. It installs the package and runs
`packages/desktop/script/smoke-windows-linux.mjs` against
`/opt/HarnessDesk/harnessdesk` under `xvfb-run`, with the same nine checks as
on Windows. It smokes the installed app, not `release/linux-unpacked`, because
Ubuntu 24.04 restricts unprivileged user namespaces: without the profile the
package installs, Electron's sandbox stops the app before its first window.
The run's `harnessdesk-linux-x64` artifact holds the package and the smoke
record.

Build it on Linux, for the same reason as on Windows: pnpm installs only the
host platform's agent SDK binary. `pnpm --filter @harnessdesk/desktop run
dist:linux` makes the package; `pack:linux` makes only the
`release/linux-unpacked` folder.

`beforePack` fetches the pinned Node `linux-x64` archive, checks its SHA-256
against `LEAD_NODE.sha256.linux.x64`, and keeps `bin/node` and `LICENSE` in
`.lead-node/linux-x64`, packed as `resources/lead-node/bin/node`. The macOS
helpers are not built or packed.

**The keyring.** The desk encrypts what it stores with Electron's
`safeStorage`, which on Linux needs an unlocked Secret Service keyring (GNOME
Keyring or KWallet), chosen from the desktop the app starts in. A normal
desktop sign-in unlocks it. Without one, agent credentials are kept with file
permissions only (the host reports which), and signing in to a HarnessDesk account
is refused with a sentence that names the keyring. The desk asks the keyring at
start the asynchronous way, for three seconds at most (`packages/desktop/electron/keystore.mjs`),
so a locked keyring that cannot ask for its password no longer holds the window
for the 20 to 28 seconds the synchronous question waits. The question goes on
after the wait: a keyring unlocked at its own prompt later is logged, Sign in
then says to open HarnessDesk again, and the next start uses the keyring. A remote desktop session usually has no unlocked keyring until
`pam_gnome_keyring` is in its PAM stack. The smoke passes
`--password-store=basic` so that it never waits on one.

**Off on Linux, and why.** Computer use, the phone's view of this computer's
apps and the iOS simulator need macOS helpers, and the host reports them
unavailable with the reason. The menu bar item is a macOS convention, so
closing the last window quits, as on Windows. The command-line launcher, the
desk's tool gateway and git steering all work, because they rely only on POSIX
file ownership and shell scripts.

**A Linux release would still need** a release step that builds on Linux and
publishes the package with its `latest-linux.yml`, then `linux` added to
`FEED_PLATFORMS` so the updater offers it.
