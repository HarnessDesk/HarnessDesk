# Computer use checks — 2026-11-26

Implementation evidence on the local feature branch. The final source integration
is `99dc20ac8`; the subsequent documentation commit adds the access guide.
No live native-app sitting or live agent-provider call was performed.

## Gates

| Command | Result |
| --- | --- |
| `pnpm check:push --fast` | Passed against the committed source and access guide, 186.2 seconds. Selected gates, script tests, Node build and UI typecheck passed. Node-package tests, browser specs and native shell smoke are skipped by this mode, not passing evidence. |
| `pnpm layering` | Passed, including runtime-neutral UI and adapter/kernel boundaries. |
| `node script/design-audit.mjs --strict` | Passed. Enforced categories are zero; the existing advisory layout findings remain. |
| `node script/design-doc.mjs --check` | Passed. Regeneration produced no design-system reference change because no primitive changed. The interface guide was updated. |
| `pnpm exec tsc -b` | Passed. |

The default selected command-line Swift toolchain cannot build the native helpers
in this sandbox. The optional build steps report this and remove stale staged
binaries; a Node build passing does not establish a packaged native helper.
The new helper was compiled and tested separately with full Xcode and writable
module caches:

```sh
env DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  CLANG_MODULE_CACHE_PATH=/tmp/hd-mac-clang-cache \
  SWIFTPM_MODULECACHE_OVERRIDE=/tmp/hd-mac-swift-cache \
  swift test --disable-sandbox --package-path packages/cordis-host/native/mac-control
```

**Passed:** seven Swift tests and compilation of the complete executable.
SwiftPM cache warnings reflect the restricted host. An ARM64 release build also
passed with the same environment, `swift build --disable-sandbox`, release mode
and local debug-symbol generation disabled. The production build retains its
normal release settings.

## Automated feature and adjacent checks

| Area | Result and boundary |
| --- | --- |
| Host approvals, settings, lifecycle and adjacent method/ceiling checks | 70 passed. Fake runtime and helper only. Includes per-app consent, exclusive ownership, stop/close, delayed interrupt acknowledgement, Off during a pending write, idle before completion and old authority across a new turn. |
| Capability/helper/broker/plugin and dynamic-tool adapter checks | 50 passed. Includes real Cordis proxy calls, supervised fake plugin, tool schemas, cancellation, action bounds, policy, namespace descriptions, expired timer authority and fake-agent projection. |
| Desktop indicator, startup repair, native build and packaging checks | 50 passed, three native smoke checks skipped after the normal build removed unavailable native output. Fake displays/windows/shortcuts cover cleanup and display changes. |
| Earlier staged ARM64 packaging/build/helper smoke | 34 passed, zero skipped. Only version, malformed request and idle termination were sent to the built helper; no desktop inspection or input. Small subsequent native bounds/preflight changes were compiled by the final Swift test, without rerunning this staged smoke. |
| Protocol full package suite | 629 passed. |
| UI full Vitest run | 844 files and 11,301 tests passed before the final unavailable-helper Off-control regression. |
| Final Computer settings regression suite | Six passed after that change; final UI typecheck also passed. |

Broader Node-package runs were also attempted:

| Command | Result |
| --- | --- |
| `node --test packages/cordis-host/dist/test/*.test.js` | 253 passed, two failed, one skipped. Both failures were fixture loopback listeners refused with `EPERM`. |
| `node --test packages/plugins/dist/test/*.test.js` | 296 passed, one failed: fixture loopback setup refused with `EPERM`. |
| `node --test packages/extension-host/dist/test/*.test.js` | 90 passed, eight failed: confinement-fixture loopback setup refused with `EPERM`. |
| `pnpm --filter @harnessdesk/desktop test` | Final run: 410 passed, four existing cookie-process fixture failures, three native smoke skips. Cookie fixtures could not produce their owned-process probe files in this restricted host. The changed startup/indicator/build/packaging scope passes separately above. |

These broad runs preceded the last focused repairs; they are not a substitute
for final focused evidence, and their environment failures are not green runs.
No gate or fixture permission was weakened.

## Still awaiting a live sitting

- Permission prompt attribution and grants in a signed application.
- Actual AX contents, secure-field behaviour, Unicode input and app activation.
- Window compositing, ordering, mixed display scales and screen-lock detection.
- The indicator above real full-screen apps and Esc latency during real input.
- Intel build, signed/notarized packaging and packaged resource loading.
- Live TextEdit with a new untitled document, and cross-runtime native-app tasks.
- Visual review of the light/dark preview fixtures. The connected browser host
  was unavailable; isolated Chromium launch was refused by the sandbox's Mach
  port policy. Vitest exercised the actual settings and approval components.

The native helper implements display capture, but agent tools currently require
an app. Exposing a whole display without an access model for every visible app
would bypass per-app consent. This remains an explicit owner-facing limitation.
