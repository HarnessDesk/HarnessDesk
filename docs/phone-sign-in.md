# Signing agents in from your phone

A computer with no screen still needs its agents signed in. A paired phone can do that: the agent's own sign-in runs on the computer, and the phone is the browser it needs. The phone opens the vendor's page and types or brings back a code. What the sign-in makes is kept by the agent, on that computer, where it keeps it for any other sign-in.

HarnessDesk never copies a sign-in from one machine to another, never sees a password, and gives a phone no account name or address.

This page is the contract the phone app follows. The shapes are `packages/protocol/src/phone-signin.ts`.

## Who may do it

Signing in changes which account an agent works as, who is billed for it and who can read that work, for everyone who uses the computer. So it is a permission of its own, `signIn`, and no phone has it by default: not reading, not running work and not answering questions implies it. One permission covers all four calls, because a phone that may not sign an agent in has no use for the list.

Give it to one phone on the computer, and take it back the same way: **Settings › Mobile › Sign agents in from a phone** has a switch for each paired phone. On a computer with no window, use the id `phone list` shows:

```sh
harnessdesk-host phone sign-ins <id> on
harnessdesk-host phone sign-ins <id> off
```

Taking it back, removing the phone or turning phone access off ends a sign-in that phone has open, on the connection it already holds.

A phone cannot sign an agent out, add a second account or store an API key. Those stay on the computer. The computer starts the agent and asks it before each sign-in, and goes no further with one that says it is signed in, or that cannot say. A refused conversation does not count as that answer from an agent that has a command to say who is signed in. So a sign-in the service has stopped accepting, but the agent still lists, is renewed on the computer. A check that fails without saying that nobody is signed in is no answer either, so nothing is started then.

The computer asks again whenever the agent says its account moved while a sign-in is open, and before every code, since an agent signed in at a terminal may say nothing. If the agent is signed in by then, the attempt ends as `done` and its own flow is stopped. If the agent cannot say, the attempt ends as `failed`. A code waits for that answer, and is never handed to an agent that holds an account. One sent again within 30 seconds of an answer goes by it; later than that, the agent is asked anew.

## Which agents

A phone can finish a sign-in in two ways: the vendor gives a code to type on any device, or the vendor's page works on any device and, where it asks, gives a code to paste back. A sign-in that ends by sending the browser to an address on the computer itself cannot finish on a phone, and is not offered there. Neither is an API key.

| Agent | From a phone | How, or where instead |
| --- | --- | --- |
| Codex | Yes | Device code. The account's security settings may have to allow device codes first. Its browser sign-in is not offered: it ends at an address on the computer |
| Claude Code | Yes | Open the page, then paste back the code it shows |
| Cursor | Yes | Open the page. Nothing to paste |
| Grok Build, unified CLI | Yes | Device code |
| Grok Build, earlier CLI | No | `grok login --device-auth` in a terminal |
| Devin | No | `devin auth login` in a terminal |
| GitHub Copilot | No | `copilot login` in a terminal |
| OpenCode | No | `opencode auth login` in a terminal |
| Cline | No | `cline auth` in a terminal, or its API key |
| Hermes Agent | No | `hermes setup` in a terminal |
| Gemini CLI, CodeBuddy Code, Kimi CLI, pi | No | Their own sign-in, inside the agent |
| Antigravity | No | It opens a browser on the computer and gives no link |
| OpenClaw | No | Its gateway's token |
| DeepSeek Harness | No | An API key on the computer |

The table is what each adapter declares. `packages/server/test/phone-signin-agents.test.ts` fails when a built-in agent's declaration and this table differ. The sign-ins themselves were tested against scripted agents, not against the vendors' services.

## Methods

Every method goes over the phone link like the phone's other calls and needs the `signIn` tier. A phone without it is refused with the link error `tierNotGranted` before the computer does any work. Params that are not exactly the ones below are refused with `badRequest`, and the refusal never repeats them. The link stamps which phone is calling; anything a phone says about that is overwritten.

| Method | Params | Answer |
| --- | --- | --- |
| `phone/signin/list` | `{ agent? }` | `PhoneSignInList` |
| `phone/signin/start` | `{ agent, way }` | `PhoneSignInAnswer` |
| `phone/signin/code` | `{ id, code }` | `PhoneSignInAnswer` |
| `phone/signin/cancel` | `{ id }` | `PhoneSignInAnswer` |

An answer is either `{ attempt }` or `{ problem, code }`. A `problem` is a sentence for the person and `code` says which one it is. Neither is a broken link.

### `phone/signin/list`

Every agent on the computer, in the computer's order.

```json
{
  "agents": [
    {
      "agent": "codex",
      "name": "Codex",
      "brand": "codex",
      "state": "needed",
      "ways": [{ "id": "chatgptDeviceCode", "label": "Sign in with a code" }]
    },
    {
      "agent": "github-copilot-cli",
      "name": "GitHub Copilot",
      "brand": "githubcopilot",
      "state": "needed",
      "ways": [],
      "note": "This agent cannot be signed in from a phone. Sign it in on that computer.",
      "command": "copilot login"
    }
  ]
}
```

| `state` | Meaning |
| --- | --- |
| `signedIn` | The agent says it has an account. Its service may still have stopped accepting it |
| `needed` | It has none, or its service asked for a new sign-in |
| `unknown` | The computer has not asked it yet, or it did not answer. A start is refused with `agentUnavailable` until it does |
| `untracked` | The agent keeps its sign-in to itself, so the computer cannot say |
| `unavailable` | Its program is missing or will not run |

`ways` is empty when a phone cannot sign it in, and `note` and `command` then say what to do on the computer. `command` is text to show, never something to run from the phone.

The plain list starts no agent, so one that has not run yet can be `unknown`. Ask with `{ "agent": "codex" }` when the person opens that agent's row: that starts it if needed and can take up to 20 seconds.

`busy: true` means another phone is signing that agent in. Its page and code are never shown to a second phone.

### `phone/signin/start`

`way` is an `id` from that agent's `ways`. The answer comes as soon as the page is known, or after 8 seconds with `step: "starting"`.

A way with a code to type:

```json
{
  "attempt": {
    "id": "40790a3a1a7b23e46632f14e9463a340",
    "agent": "codex",
    "step": "open",
    "url": "https://auth.example.com/codex/device",
    "code": "ABCD-1234",
    "expiresAt": 1798068381496
  }
}
```

A way whose page gives a code to bring back:

```json
{
  "attempt": {
    "id": "f1acfa9ce39c58f8eacba7d52564332d",
    "agent": "claude-code",
    "step": "open",
    "url": "https://auth.example.com/flow/abc123",
    "takesCode": true,
    "expiresAt": 1798068381496
  }
}
```

`takesCode` can arrive a moment after `open`, and a sign-in that takes a code can also finish without one. Starting the same way again returns the open attempt. Starting another way on the same agent ends the first.

```json
{ "problem": "Another phone is signing Codex in.", "code": "busy" }
```

| `step` | Meaning |
| --- | --- |
| `starting` | The agent has not given its page yet |
| `open` | `url` is ready, with `code` to type there or `takesCode` for one to bring back |
| `checking` | The agent is trying the pasted code |
| `done` | The agent is signed in, by this sign-in or by another one that finished first |
| `failed` | Over; `error` says why, in a sentence |

`url` is always `https`. `url`, `code` and `takesCode` are gone once the attempt is `done` or `failed`. `expiresAt` is when the computer stops waiting: 15 minutes after the start, in epoch milliseconds. An attempt also ends when its agent is removed from the computer.

### `phone/signin/code`

Sends the code the vendor's page showed. White space around it is removed. At most 4,096 characters.

```json
{ "id": "f1acfa9ce39c58f8eacba7d52564332d", "code": "right-code#state" }
```

The answer is the attempt, normally at `checking`. The outcome follows as a change on the `signIns` topic. When the agent refuses the code and still waits, the attempt goes back to `open`:

```json
{
  "attempt": {
    "id": "f1acfa9ce39c58f8eacba7d52564332d",
    "agent": "claude-code",
    "step": "open",
    "url": "https://auth.example.com/flow/abc123",
    "takesCode": true,
    "codeRefused": true,
    "expiresAt": 1798068381496
  }
}
```

A wrong code can also end the attempt as `failed`: that is the agent's choice. Start again then.

### `phone/signin/cancel`

```json
{
  "attempt": {
    "id": "f1acfa9ce39c58f8eacba7d52564332d",
    "agent": "claude-code",
    "step": "failed",
    "expiresAt": 1798068381496,
    "error": "You cancelled this sign-in."
  }
}
```

### Problems

| `code` | Meaning | What helps |
| --- | --- | --- |
| `busy` | Another phone is signing this agent in | Wait, or finish there |
| `signedIn` | The agent says it is signed in already | Read the list again. If its service has stopped accepting it, sign in on the computer |
| `notFromPhone` | This agent, or this way, cannot be signed in from a phone | Show `note` and `command` |
| `agentUnavailable` | The agent is missing, will not start or did not answer | Try again, or look at the computer |
| `ended` | That sign-in is over, or was never this phone's | Start again |
| `codeNotTaken` | It is not waiting for a code now, or could not take it | Read the list again; let the person send the code again |

## The `signIns` topic

`{ "v": 1 }` and nothing else, sent to phones with `signIn` when any answer above may read differently. Read the list again when it arrives, one read at a time. It carries no agent, page or code.

## What the phone app should do

- **Keep going in the background.** Opening the vendor's page sends the app to the background and can drop the link. The sign-in goes on without it. On every reconnect, read the list: `attempt` is there while it is open and for 10 minutes after it ended, even if the app was closed.
- **Hold nothing.** Do not write `url`, `code` or a pasted code to disk, a log, a notification or analytics.
- **Open `url` in the system browser,** where the person's own sign-in and password manager are. Do not read the page, or fill it in.
- **Show the whole code,** offer to copy it, and show the time left from `expiresAt`.
- **A phone learns it has no `signIn` from the refusal** `tierNotGranted` to `phone/signin/list`. Say where it is given: Settings › Mobile on that computer, or `harnessdesk-host phone sign-ins <id> on` on one with no window.

## Limits

- One sign-in at a time for each agent. One started in the desk's own window is not shown to phones, and either can replace the other.
- When an agent holds several accounts as separate entries, each is its own row, shown as the agent and a number: `Agent (account 2)`. It is the computer's own number for that account, the one Usage and New chat show too. Signing out or in, or leaving the account out of Usage, does not change it; removing an account moves the ones after it up. So tell rows apart by `agent`, never by the name. An extra account a person could name is shown the same way, whatever it is called on the computer.

## What leaves the computer, and what is kept

The page, the code to type and a pasted code travel only inside the phone's end-to-end encrypted session, and are held in memory while the sign-in is open. The host's log records which phone started a sign-in, on which agent, which way and how it ended. It never records the page or a code. [Where your data goes](data-boundaries.md#signing-agents-in-from-a-phone) has the whole list.
