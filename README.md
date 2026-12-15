<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/svgs/harnessdesk-icon-white-transparent.svg" />
    <img src="assets/brand/svgs/harnessdesk-icon-black-transparent.svg" width="56" valign="middle" alt="" />
  </picture>
  HarnessDesk
</h1>

<p align="center">
  <a href="https://github.com/HarnessDesk/HarnessDesk/releases/latest"><img src="https://img.shields.io/github/v/release/HarnessDesk/HarnessDesk?style=flat-square&label=release&color=blue" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/macOS-13%2B-black?style=flat-square&logo=apple&logoColor=white" alt="macOS 13 or later" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue?style=flat-square" alt="MIT licence" /></a>
</p>

<p align="center">
  <strong>Where your agents work, whoever made them.</strong><br/>
  Chat with any coding agent and switch mid-conversation. Put several on one job and let them check each other.
  Hand the follow-up to Lead, and answer from your phone when you are away from the desk.
</p>

<h3 align="center"><a href="https://github.com/HarnessDesk/HarnessDesk/releases/latest"><ins>Download for macOS</ins></a> · <a href="docs/README.md"><ins>Documentation</ins></a></h3>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-race-dark.gif" />
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-race-dark-poster.png" />
    <source media="(prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-race-light.gif" />
    <img src="docs/images/app/readme-race-light-poster.png" width="960" alt="Side by side: Codex and Claude Code each build a self-playing runner game in their own browser, Moonberry Express and Lantern Hop. Codex finishes first, Claude Code follows, the judge picks Codex’s attempt, and Merge waits for you." />
  </picture>
</p>

<p align="center"><sub>Two agents, one brief, a browser each. The judge picks; you merge.</sub></p>

<p align="center"><sub>Works with the agents you already run</sub></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/agents-dark.svg" />
    <img src="docs/images/agents-light.svg" width="912" alt="Codex, Claude Code, Cursor, Gemini CLI, DeepSeek Harness, GitHub Copilot, OpenCode, Cline, Windsurf, Antigravity, Kiro, Kilo Code, Devin, Trae, Amp, CodeBuddy, Goose, Hermes, Junie, Pi, Poolside, Qoder and OpenClaw" />
  </picture>
</p>

<p align="center">…or any agent that speaks ACP. <a href="docs/agent-capabilities.md">What each one can do →</a></p>

## What you get

| | |
| --- | --- |
| **[One desk for every agent](#one-desk-for-every-agent)** | Every agent's chats in one sidebar. Switch a chat to another agent without losing its history. |
| **[Lead](#lead-plans-the-work-and-follows-it)** | One conversation that plans a goal, starts the chats and Teams it needs, and asks you before anything ships. |
| **[Teams and Flows](#teams-that-check-each-others-work)** | Write, check, review, fix, land: agents from different vendors run one process you set once. |
| **[Mobile](#answer-from-your-phone)** | Follow conversations, answer approvals and use this Mac's apps from a paired phone. |
| **[Browser and computer use](#agents-that-can-see-and-click)** | Each agent gets its own browser, and can operate the Mac apps you allow. |
| **[Dashboard](#know-what-it-costs)** | What each agent spent, and how much each account has left before a limit stops you. |

## One desk for every agent

Codex, Claude Code, Cursor, Gemini CLI and the rest open in the same window, grouped by project, each still signed in with its own account.

- **Switch agent, keep the chat.** Move a chat to another agent between turns, start fresh beside it, or bring its work into a new chat. The next agent gets a handoff you can read. [Docs →](docs/interface.md#the-composer)
- **Local or a worktree.** Work in the project folder itself, or give a chat its own worktree and merge it back when you choose.
- **Permissions you can read.** Each chat names its permission level, and a careful level you pick becomes that agent's starting level for its next chat.
- **A folder of repositories is one project.** Changes lists each repository, and one commit message covers them all.
- **Notes on the diff.** Pick lines in Changes, pin a note to them, and send it straight to the agent.

## Lead plans the work and follows it

Tell Lead what you want done. It answers questions in plain replies, runs a small task in one ordinary chat, and turns larger work into a plan: the steps, who takes each one, the checks that must pass and a spending limit. Nothing starts until you approve the plan, and publishing, merging and deleting always ask again.

While the work runs, Lead watches the chats and Teams it started, retries a run held up by a rate limit, and brings back only what needs you. Come back after a while and a **While you were away** card lists what finished, what stopped and what is waiting on you.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-lead-dark.png" />
    <img src="docs/images/app/readme-lead-light.png" width="100%" alt="Lead with a plan waiting for approval: its steps, what counts as done, a spending limit of $5.00 and four rounds, and Approve or Decline. Beside it, the goal, the workers and the work that needs you." />
  </picture>
</p>

Lead is off until you turn it on in Settings › Lead, and it uses a model key you add there. [Docs →](docs/interface.md#lead)

## Teams that check each other's work

Write, check, review, fix, land: every Run follows the Flow you set. When a check fails or a reviewer asks for a change, you watch it loop back, and you see the one step waiting on you.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-run-dark.gif" />
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-run-dark-poster.png" />
    <source media="(prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-run-light.gif" />
    <img src="docs/images/app/readme-run-light-poster.png" width="100%" alt="The path a Run took: Write, Check passing on its third try, Review asking for one change, Fix, Review approving, Land, and a step waiting for you to merge." />
  </picture>
</p>

A Team's board shows twelve jobs at a glance: what is working, what is in review and what is blocked on you, with the checks, the diff and the pull request on each card.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-board-dark.gif" />
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-board-dark-poster.png" />
    <source media="(prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-board-light.gif" />
    <img src="docs/images/app/readme-board-light-poster.png" width="100%" alt="A Team’s board with columns for Needs you, Working, In review, To do and Ready." />
  </picture>
</p>

Race two agents on one brief and let a judge pick, ask a reviewer from a different vendor than the writer, or hand a conversation to another agent with a packet it can pick up. [Flows →](docs/flows.md) · [Multi-agent →](docs/multi-agent.md)

## Answer from your phone

Pair a phone in Settings › Mobile by scanning a code. From the phone you can:

- **Follow a conversation as it works**, with its steps, output and answer arriving as they happen.
- **Answer an agent's request.** A plain request, such as reading files or running the project's own tests, can be allowed straight from the notification; anything that deserves a closer look opens its card, and the desk checks every answer itself.
- **Use this Mac's apps.** Open a window on the phone, reshaped to its screen, and tap, type and scroll in it. The first thing it is for: finishing a sign-in in a browser on the Mac while you are away from it.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-mobile-dark.png" />
    <img src="docs/images/app/readme-mobile-light.png" width="720" alt="Settings › Mobile: a pairing code to scan, the link to paste instead, and two paired devices with what each may do." />
  </picture>
</p>

Mobile is off until you turn it on, and each phone needs its own permission to use apps. Using apps from a phone needs macOS 14, with Screen Recording and Accessibility allowed on the Mac. A phone on the same network pairs without an account; signing in to a HarnessDesk account lets it reach the desk from anywhere through an end-to-end encrypted relay. [Phone and apps →](docs/phone-screen.md) · [What is hosted →](docs/open-and-hosted.md)

## Agents that can see and click

- **[A browser per agent](docs/browser-control.md).** Each agent opens, clicks and reads its own pages inside the window, where you can watch.
- **[Computer use](docs/computer-use.md).** An agent can open a Mac app, read its controls and operate it, one app at a time and only the apps you allow. It needs macOS 14 or later.
- **[iOS Simulator and Android](docs/extending.md).** Agents boot a simulator, tap through the app and read the screen.
- **Plugins.** Fourteen built in. HarnessDesk projects its 101 built-in plugin tools into each agent’s tool interface, so every agent gets the same tools under the same rules, whoever made it. [Docs →](docs/extending.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-computer-dark.png" />
    <img src="docs/images/app/readme-computer-light.png" width="726" alt="An agent asks to use TextEdit with full access: Deny, or Allow for this conversation." />
  </picture>
</p>

## Know what it costs

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-dashboard-dark.gif" />
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-dashboard-dark-poster.png" />
    <source media="(prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-dashboard-light.gif" />
    <img src="docs/images/app/readme-dashboard-light-poster.png" width="720" alt="The Dashboard’s three bands in turn: what each agent spent over 30 days, how much each account has left, and a year of activity. The still shows spending." />
  </picture>
</p>

<p align="center"><sub>Which agent spent what · Before a limit stops you · Where the work went. <a href="docs/usage-dashboard.md">Docs →</a></sub></p>

## A quick tour

<table>
<tr>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-tour-teams-dark.png" />
    <img src="docs/images/app/readme-tour-teams-light.png" width="100%" alt="The Teams page: Teams that need you first, each with its progress, project and Seats." />
  </picture>

**Every Team, one board**<br/>
See what needs your answer, what is working and what is ready, across every agent in the Team. [Docs →](docs/interface.md#the-teams-page)

</td>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-tour-run-dark.png" />
    <img src="docs/images/app/readme-tour-run-light.png" width="100%" alt="A Run’s page: the path it took so far, its state and round, and its two Seats." />
  </picture>

**Follow each step**<br/>
Watch write, check, review and fix as they happen, and see where a Run waits for you. [Docs →](docs/interface.md#a-teams-run)

</td>
</tr>
<tr>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-flows-dark.gif" />
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-flows-dark-poster.png" />
    <source media="(prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-flows-light.gif" />
    <img src="docs/images/app/readme-flows-light-poster.png" width="100%" alt="The Flows page: Alignment draws Propose, Align and Build; Side by side draws Competitor, Judge and Referee." />
  </picture>

**Set the process once**<br/>
Set the steps, rules and triggers once, such as who checks, who reviews and what lands after both. [Docs →](docs/flows.md)

</td>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-tour-library-dark.png" />
    <img src="docs/images/app/readme-tour-library-light.png" width="100%" alt="A skill’s page: its SKILL.md, the three agents that load it, its source, its files and its cost per turn." />
  </picture>

**See what each skill costs**<br/>
Open a skill from Customize in the sidebar to see who loads it, where it came from and what it costs, then trim the dead weight. [Docs →](docs/interface.md#settings)

</td>
</tr>
<tr>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-tour-runtimes-dark.png" />
    <img src="docs/images/app/readme-tour-runtimes-light.png" width="100%" alt="Runtimes: one needs attention and says why; the ready ones show the account each is signed in as." />
  </picture>

**Every runtime, ready or not**<br/>
See which agents are ready, which need attention and why, and which account each signs in with. [Docs →](docs/runtimes.md)

</td>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-tour-chats-dark.png" />
    <img src="docs/images/app/readme-tour-chats-light.png" width="100%" alt="A chat started without a project: the answer, and the folder of its own it was given." />
  </picture>

**Ask first, pick a folder later**<br/>
Start a chat before you choose a project: it gets a folder of its own and waits under Chats. [Docs →](docs/interface.md#the-sidebar)

</td>
</tr>
</table>

## The same Run, from your terminal

Script it, or let your agent run it. [Docs →](docs/cli.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/images/app/anim-cli-dark.svg" />
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/anim-cli-dark-poster.png" />
    <source media="(prefers-reduced-motion: no-preference)" srcset="docs/images/app/anim-cli-light.svg" />
    <img src="docs/images/app/anim-cli-light-poster.png" width="100%" alt="An illustrated split screen: a terminal starts the comparison Flow and HarnessDesk follows the same Run to the merge step." />
  </picture>
</p>

## Bring your agents. Keep your setup.

- **No new bill.** Each agent keeps its own sign-in, so the plans you already pay for keep working. HarnessDesk is free and adds nothing on top.
- **Your code stays with you.** Agents work in your own folders, and the desk keeps its records on your machine. Nothing leaves it unless you turn that on. [Data boundaries →](docs/data-boundaries.md)
- **No account needed.** Everything that works on your Mac keeps working without a HarnessDesk account. An account adds what needs a server: reaching the desk, and its alerts, from a phone away from your network. [Vision →](VISION.md)
- **One policy, one audit log.** The same rules apply whichever agent asked. [Architecture →](docs/architecture.md)
- **Read it before you trust it.** HarnessDesk is open source under the MIT licence. [Extend it with plugins →](docs/extending.md)

## Install

Download the signed, notarized app for macOS 13+, Apple silicon or Intel, from the [latest release](https://github.com/HarnessDesk/HarnessDesk/releases/latest). It updates itself. Then bring an agent you already use: [getting started](docs/getting-started.md) covers installing and signing in to the main ones, and how to add any other agent from the ACP registry or by its own command.

**Build from source** with Node 22.19+ and pnpm 10:

```bash
pnpm install
pnpm build
pnpm app
```

[CONTRIBUTING.md](CONTRIBUTING.md) is the way in; security reports go to [SECURITY.md](SECURITY.md).

## Licence

MIT. HarnessDesk is an independent project, not affiliated with, endorsed by, or sponsored by any of the vendors whose agents it drives; their names appear here only to identify their software. The extension kernel is DeepSeek's Cordis (MIT), and the Codex protocol types are generated from `openai/codex` (Apache-2.0). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [TRADEMARKS.md](TRADEMARKS.md).
