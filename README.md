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
  Run Codex, Claude Code, Cursor and OpenCode as one team on your Mac:<br/>
  one agent writes, an agent from another vendor reviews, and you approve the merge.
</p>

<h3 align="center"><a href="https://github.com/HarnessDesk/HarnessDesk/releases/latest"><ins>Download for macOS</ins></a> · <a href="docs/README.md"><ins>Documentation</ins></a></h3>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-race-dark.webp" />
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-race-dark-poster.png" />
    <source media="(prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-race-light.webp" />
    <img src="docs/images/app/readme-race-light-poster.png" width="960" alt="Side by side: Codex on Astra 6.3 and Claude Code on Opus 5.6 each build a 3D game that plays itself, in a browser of their own. Both start as grey blocks. Codex finishes Sky Rally, a stunt plane over an alpine lake; Claude Code finishes Ninth Wave, an axolotl surfing a giant wave. The judge picks Ninth Wave, and a person presses Merge." />
  </picture>
</p>

<p align="center"><sub>Two agents, one brief, a browser each. Both games are exactly as the agents wrote them. The judge picks; you merge.<br/>A race between two vendors starts from the <a href="docs/cli.md#harnessdesk-flow-start">command line</a> today; in the app, Side by side races Codex agents.</sub></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/agents-dark.svg" />
    <img src="docs/images/agents-light.svg" width="912" alt="Codex, Claude Code, Cursor, Gemini CLI, DeepSeek Harness, GitHub Copilot, OpenCode, Cline, Windsurf, Antigravity, Kiro, Kilo Code, Devin, Trae, Amp, CodeBuddy, Goose, Hermes, Junie, Pi, Poolside, Qoder and OpenClaw" />
  </picture>
</p>

<p align="center">…or any agent that speaks ACP. <a href="docs/agent-capabilities.md">What each one can do →</a></p>

## Agents that check each other

Codex writes, Claude Code reviews, and a failed check goes back to be fixed. You decide the merge. [Teams →](docs/multi-agent.md) · [Flows →](docs/flows.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-run-dark.webp" />
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-run-dark-poster.png" />
    <source media="(prefers-reduced-motion: no-preference)" srcset="docs/images/app/readme-run-light.webp" />
    <img src="docs/images/app/readme-run-light-poster.png" width="100%" alt="The path a Run took: Codex writes, a check passes, Claude Code reviews and asks for a change, Codex fixes it, Claude Code approves, the change lands, and the last step waits for you." />
  </picture>
</p>

## And one desk for the rest

<table>
<tr>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-limits-dark.png" />
    <img src="docs/images/app/readme-limits-light.png" width="100%" alt="What is left on six accounts: one may run out and shows 22%, the others are ready." />
  </picture>

**Keep going past a usage limit**<br/>
See what every account has left. When one runs out, the work carries on with another account or another agent. [Docs →](docs/usage-dashboard.md)

</td>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-switch-dark.png" />
    <img src="docs/images/app/readme-switch-light.png" width="100%" alt="One conversation that started with Codex and switched to Claude Code, which finds a problem in the change and fixes it." />
  </picture>

**Change agent, keep the conversation** <sup>Beta</sup><br/>
The next agent gets a handoff you can read, and the chat stays in one place. [Docs →](docs/interface.md#the-composer)

</td>
</tr>
<tr>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-flows-dark.png" />
    <img src="docs/images/app/readme-flows-light.png" width="100%" alt="A built-in Flow, Write and review: a writer, a reviewer who can send it back, and a person who decides." />
  </picture>

**Decide the steps once**<br/>
A Flow says who writes, who reviews and where you step in. Start from a built-in one or draw your own. [Docs →](docs/flows.md)

</td>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-walkthrough-dark.png" />
    <img src="docs/images/app/readme-walkthrough-light.png" width="100%" alt="A walkthrough’s first step, Follow the retry, above the three lines of code it explains." />
  </picture>

**Have a change explained** <sup>Beta</sup><br/>
The agent that wrote it walks you through the diff, one step at a time. [Docs →](docs/interface.md#reading-changes)

</td>
</tr>
<tr>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-computer-dark.png" />
    <img src="docs/images/app/readme-computer-light.png" width="100%" alt="An agent asks to use TextEdit: Deny, or Allow for this conversation." />
  </picture>

**Let an agent use a Mac app** <sup>Beta</sup><br/>
One app at a time, and only the apps you allow. [Docs →](docs/computer-use.md)

</td>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app/readme-plugin-dark.png" />
    <img src="docs/images/app/readme-plugin-light.png" width="100%" alt="A plugin’s own panel: a build on its way to testers, sessions without a crash, and testers a day." />
  </picture>

**Build the tool you are missing** <sup>Beta</sup><br/>
A plugin can draw its own panel, give every agent a new tool, and stop for your yes. [Plugin UI guide →](docs/plugin-ui.md) · [Developer guide →](docs/extending.md)

</td>
</tr>
</table>

<sub>**Beta** is in the newest [0.8.0 beta](https://github.com/HarnessDesk/HarnessDesk/releases) and comes to everyone with 0.8.0. Everything else is in the latest release.</sub>

## Also in the box

- **[A browser for each agent](docs/browser-control.md)** that you can watch and take over.
- **[A worktree for each job](docs/interface.md)**, so two agents can change the same files without colliding.
- **[One place for every skill](docs/interface.md#settings)**: which agents load it, where it came from and what it costs each turn.
- **[A command line](docs/cli.md)** to start a Team or answer a question from your terminal.
- **[Other machines](docs/machines.md)** over SSH, in the same window, or a Linux server that keeps working when your Mac is closed. <sup>Beta</sup>
- **[Your phone](docs/getting-started.md#from-your-phone)**: start a saved Flow, follow a Team, answer what waits for you, and use an app on your Mac. <sup>Beta</sup>
- **[The assistant you already use](docs/getting-started.md#use-harnessdesk-from-another-assistant)**: Codex or Claude Code can open HarnessDesk, hand out a task and read what it changed, once you allow it. <sup>Beta</sup>
- **Plugins.** Fifteen built in. HarnessDesk projects its 124 built-in plugin tools into each agent’s tool interface. [Write your own →](docs/extending.md)

[Lead](docs/interface.md#lead), one conversation that plans work and follows it, is optional and off until you turn it on. The phone app is still in testing and not in the App Store yet, and nothing answers a phone until you turn it on.

## Free, open, and on your machine

- **No new bill.** HarnessDesk is free. Each agent keeps its own sign-in and the plan you already pay for.
- **No account needed, and no analytics.** HarnessDesk keeps its records on your Mac; each agent talks to its own provider, as it always did. [Every request, listed →](docs/data-boundaries.md)
- **Open source, MIT.** [Read how it works →](docs/architecture.md)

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
