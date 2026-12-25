# What is open, and what is hosted

HarnessDesk runs the desktop and its host on this machine. Account sign-in is
an optional connection to a hosted service. LAN phone pairing is a separate
local connection and needs no account link.

## What this desktop implements

- **Account.** Settings › Account starts sign-in in the system browser, shows
  the desk name and matching code, and polls for the person's approval. The
  host proves its own key for a renewable desk session and reads account and
  linked-phone metadata. Rename, linked-phone removal, sign-out and account
  deletion use that session. The browser's account session stays in the browser.
- **Stored identity.** The desktop's OS keystore cipher protects the private
  desk key, pending approval, desk token and cached profile in a sealed file
  per service origin, excluded from backups. Account sign-in requires encrypted
  storage. The host fetches bounded raster pictures and supplies local image
  data to the renderer. A background host has no keystore. It seals the same
  files under a passphrase its person types at `harnessdesk-host start --unlock`,
  and refuses account sign-in when it was started without one.
- **Local phone.** Settings › Mobile starts the LAN listener and shows a code
  to scan on the same network; the desktop must allow the phone. It is off until
  it is turned on, and `HARNESSDESK_PHONE_LINK=1` sets that default for a desk
  with no explicit choice. A background host does the same from its command line
  (`harnessdesk-host phone …`), where its person allows the phone. The local desk key and paired-device registry live under
  `phone-link/`, independently of the account identity. Removing a phone ends
  its connection and requires a new pairing.
- **Signing agents in from a phone.** A paired phone given that permission can
  start an agent's own sign-in on this computer, open the vendor's page and
  carry the code. The agent keeps the result where it always does. No sign-in is
  copied between computers. [phone-sign-in.md](phone-sign-in.md) lists the
  agents it works for.
- **Lead.** `HARNESSDESK_LEAD=1` enables the optional planning conversation.
  Its child needs a runtime whose permission model blocks the network; the
  desktop app carries one, and a standalone host needs Node 26. A host keeps its journal
  locally, sends bounded provider requests and manages local worker Flows.
- **Git publication.** The host pins the repository and publishes through the
  shared gateway. The local Git record retains approvals and outcomes; Git
  objects, pull-request text and comments go to the selected forge.

The account's Reachable from your phone switch, off until turned on, opens
the desk's connection to the account relay, which carries end-to-end encrypted
phone frames it cannot read. Signing in does not
upload conversations or files, synchronize work or enable hosted execution.
The full request inventory, payloads, timing, retention and sign-out behavior
are in [data-boundaries.md](data-boundaries.md).

## The open wire and the hosted service

The desktop integration and wire are in this repository under the MIT licence.
`packages/contract` defines account, token, pairing and relay schemas;
`packages/crypto` implements key proofs, handshakes, framing and push sealing.
Its fixed test vectors describe the bytes an implementation must reproduce.
The hosted service and phone application are outside this repository.

Building and launching the desktop does not configure the hosted account
service. By default, a packaged app and a host installed from its archive sign
in to `https://app.harnessdesk.app`, and a desktop or host run from a checkout
signs in to `https://app-staging.harnessdesk.app`, so development never creates
production accounts. A desk run from a checkout that finished signing in to
production, and not to staging, stays on production until it is signed out
there, from the desk or from anywhere else: its account and phone links live on
that service. A sign-in that was
cancelled or declined does not count. `HARNESSDESK_CLOUD_URL`
selects another HTTPS origin, and wins over either default.
Each origin has its own encrypted desk identity. Use the intended environment
explicitly; the desktop does not fall back to a different service on failure.

For local development against the staging account service, run
`pnpm app:staging`. It uses a separate `~/.harnessdesk-staging` desk by
default, with an Electron profile under that desk, so an already-running
production app cannot intercept the launch.
An explicit `HARNESSDESK_HOME` overrides that staging desk directory. Ordinary
`pnpm app` uses staging too, but in your usual desk directory, unless that desk
is signed in to production already. To choose another service, set
`HARNESSDESK_CLOUD_URL` explicitly when running `pnpm app`. Packaged builds keep
the production default.

An HTTP 503 from `POST /v1/desk/challenge` means the service is unavailable.
If its response says the service is not configured, the hosted environment
needs its own database binding and signing/challenge secrets initialized by
the service operator. A working static sign-in page does not establish that
the account API is ready. Sign-in reports service errors separately from
a request that could not reach the service; rebuilding or deleting local
credentials cannot repair missing hosted configuration.

The account service receives the public key, desk name and signed proofs used
for registration and renewal, then the authenticated account operations listed
in [the request inventory](data-boundaries.md#harnessdesk-account--only-after-you-choose-sign-in).
The private desk key and browser cookies are not sent in those requests.
Relay and push schemas describe encrypted frames, and both lanes are live.
Signed in, with Reachable from your phone on and the phone link running, the
host holds one outbound socket to the account relay (`RelayLink`, opened in
`packages/server/src/phone-link.ts`), and sends each linked phone a push sealed
under that phone's own key (`packages/server/src/phone-push.ts`). The relay
and the push service see which device, when and how many bytes, never the
content; [the request inventory](data-boundaries.md#harnessdesk-account--only-after-you-choose-sign-in)
lists every request. `script/transport-claims.json` records which lanes are
live, and `node script/check-claims.mjs` fails when a doc says otherwise.

## Where the code is

| Boundary | Source |
| --- | --- |
| Account host service | `packages/server/src/harnessdesk-account.ts`, exposed to the renderer through `account/*` |
| Account pictures | `packages/server/src/account-picture.ts` |
| Desktop encryption and external browser | `packages/desktop/electron/main.mjs` |
| Background host encryption | `packages/server/src/host-key.ts` |
| Background host commands for phones and the account | `packages/server/src/managed-commands.ts` |
| LAN phone transport and registry | `packages/phone-link` and `packages/server/src/phone-link.ts` |
| Account relay link and sealed push | `packages/phone-link/src/relay.ts`, `packages/server/src/phone-link.ts` and `packages/server/src/phone-push.ts` |
| Signing agents in from a phone | `packages/server/src/phone-signin.ts` |
| Lead child and host integration | `packages/lead` and `packages/server/src/lead` |
| Publication gateway | `packages/server/src/git-gateway` |
| Shared schemas and cryptography | `packages/contract` and `packages/crypto` |
