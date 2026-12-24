import type { AcpSecretSpec } from '@harnessdesk/adapter-acp'

import type { EmbeddedCli } from './embedded.js'

/**
 * What the desk knows about each agent it can run, beyond what the public
 * ACP registry says.
 *
 * The registry names a package or an archive per agent; it does not say
 * where `brew install` or a vendor's `curl | sh` puts the same binary, what
 * `--version` prints, which release first spoke ACP, where the agent keeps
 * its credentials, or how a person signs in. Those are the facts that
 * decide whether the copy a person already has can be driven, whether it
 * is too old, what to run to bring it current, and what to say when it is
 * signed out — and every one of them was read from the vendor's own
 * installer, package or CLI on 2026-09-05, not from a description of it.
 *
 * The table is data. Nothing in it is executed on its own authority: a
 * command named here runs only through the same paths a hand-written
 * `agents.json` row already reaches, and a path here is only somewhere to
 * *look*. What the table changes is which copy answers, and what the
 * interface can say about it.
 */

export interface CommandSpec {
  readonly command: string
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
}

export interface KnownAgent {
  /** Our key: the public registry's id where one exists, the template key otherwise. */
  readonly id: string
  readonly name: string
  /** Native Git co-author attribution for this CLI, when cited or observed. */
  readonly coAuthor?: { readonly name: string; readonly email: string }
  /**
   * Names this agent's rows were written under that the desk no longer uses
   * — the registry's own, or an older table's. A row still carrying one is
   * shown under `name`, and the registry's listing says `name` too; a name
   * someone chose for themselves is left alone. Applied where the name is
   * read, not migrated on disk: `agents.json` stays the user's file.
   */
  readonly formerNames?: readonly string[]
  /** A lobe-icons key, for the mark. */
  readonly brand?: string
  readonly tagline: string
  /** The agent's CLI on disk. */
  readonly cli: {
    /** Names it answers to on PATH; the first is the canonical one. */
    readonly commands: readonly string[]
    /** A second command name that is compatible only when it reports the unified build. */
    readonly unifiedAlias?: string
    /** Where installers put it when PATH does not say; `~` is the home. */
    readonly paths?: readonly string[]
    /** Vendor release folders, each holding the canonical command. */
    readonly versionDirectory?: string
    /** What makes it print its version; `--version` unless said otherwise. */
    readonly versionArgs?: readonly string[]
    /** The oldest release that speaks ACP the way `acp` below starts it. */
    readonly minVersion?: string
    readonly minVersionReason?: string
    /**
     * A different program from the same vendor that people have installed and
     * may expect this row to use. The desk does not run it; it says so, so a
     * person who finds it on PATH is told which copy answers and why.
     */
    readonly sibling?: { readonly command: string; readonly why: string }
  }
  /**
   * How the CLI becomes an ACP agent. `args` are appended to the CLI's own
   * path; a `bridge` is a separate program that speaks ACP on the CLI's
   * behalf and is told where the CLI is through `executableEnv`.
   */
  readonly acp: {
    readonly args: readonly string[]
    readonly env?: Readonly<Record<string, string>>
    /** Avoid one heavyweight peer per conversation when session close is unavailable. */
    readonly sharedSessionProcess?: boolean
    readonly bridge?: {
      readonly command: string
      readonly args: readonly string[]
      /** The variable the bridge reads the CLI's path from. */
      readonly executableEnv: string
      /** The variable the bridge reads the CLI's version from, when it gates a feature on it. */
      readonly executableVersionEnv?: string
      readonly minVersion?: string
      /**
       * The copy of the CLI the bridge carries, which runs when no installed copy qualifies. Named so the agent's own
       * sign-in, sign-out and status run it too, rather than a bare name nothing on this computer answers (#2700).
       */
      readonly embedded?: EmbeddedCli
    }
  }
  /** Where the vendor publishes it, so an update can be phrased for the road taken. */
  readonly publish: {
    readonly npm?: string
    readonly brew?: string
    readonly pypi?: string
    /** The agent's own update verb, when it has one. */
    readonly selfUpdate?: string
    /** The one-line install for a machine with nothing. */
    readonly installCommand: string
    readonly url?: string
  }
  /** Where the agent keeps its own world. */
  readonly home: {
    readonly path: string
    /** The variable that moves the whole home, when the agent honours one. */
    readonly env?: string
    /**
     * Where the home sits inside that variable's folder, when the variable names a parent rather than the home itself
     * (`XDG_DATA_HOME` holds `opencode/`). Absent means the variable is the home.
     */
    readonly envSubpath?: string
    /** Files inside that hold a credential — what a second account must keep apart. */
    readonly credentials: readonly string[]
    readonly config: readonly string[]
    readonly note?: string
  }
  /** How a person signs in, and how the desk can tell. */
  readonly auth: {
    readonly kind: 'browser' | 'device-code' | 'api-key' | 'terminal' | 'gateway'
    /** Prints who is signed in, when the CLI can say. */
    readonly status?: CommandSpec
    /**
     * A sign-in that prints a URL and exits 0 when done; drivable from the
     * desk. `pasteCode` is the prompt it prints when it also takes the code a
     * browser page shows, pasted into its input; `anyDevice` says its page can
     * be opened on another device than this one — see `AcpLoginSpec`.
     */
    readonly login?: CommandSpec & { readonly pasteCode?: string; readonly pasteCodeRejected?: string; readonly anyDevice?: boolean }
    readonly logout?: CommandSpec
    /** A sign-in that needs a terminal — the desk opens one on this. */
    readonly terminal?: string
    /**
     * Said in place of `terminal` for a row that moves the home, where it is
     * measured that the command signs in the default home whatever the row
     * sets. Without it, such a row is offered the command with its home in
     * front (`InstallService.describe`).
     */
    readonly terminalIgnoresHome?: string
    /**
     * An API key the desk can hold and inject, for agents that take one.
     * `installs/overlay.ts` carries a key onto the agent's row only once it
     * names the ACP method it answers (`acpMethod`) — that is, once how the
     * agent takes it has been measured; the rest describe the agent until
     * then. `optional` marks a key beside another way in, so a missing one is
     * not "signed out".
     */
    readonly secrets?: readonly AcpSecretSpec[]
    /** ACP methods the agent declares that need a step no button here can take; see `AcpAgentConfig.authMethodNotes`. */
    readonly acpMethodNotes?: Readonly<Record<string, string>>
    /** Descriptions for driveable ACP methods when the agent gives none. */
    readonly acpMethodDescriptions?: Readonly<Record<string, string>>
    readonly note: string
  }
  /** A service that must already be running for the agent to answer. */
  readonly daemon?: {
    readonly name: string
    /** Exits 0 when the service is up. */
    readonly check: CommandSpec
    readonly start: string
    readonly note: string
  }
  /**
   * A check to run before starting, whose failure output is the reason the
   * agent will not start — an agent's own `config validate`, say, which
   * knows its schema and the desk does not.
   */
  readonly preflight?: {
    readonly command: CommandSpec
    readonly remediation: string
  }
  /** What the interface should say about this agent's particular situation. */
  readonly notes?: readonly string[]
}

const cli = (command: string, ...args: string[]): CommandSpec => ({ command, args })

/**
 * What `claude auth login` prints when it waits on its input for a pasted
 * code — `Paste code here if prompted > `, printed after the link every time
 * and read line by line until the flow ends.
 */
export const CLAUDE_PASTE_PROMPT = 'Paste code here if prompted'
/**
 * What it writes to stderr when a pasted line is not `code#state` — then goes
 * on reading, without printing the prompt again (2.1.258).
 */
export const CLAUDE_PASTE_REJECTED = 'Invalid code. Please make sure the full code was copied.'

/**
 * The first DeepSeek Harness whose `acp` profile reads a key saved in its own
 * store (`.credentials.yaml`) ahead of the environment it starts with. Through
 * 0.2.0-rc.2 the launch environment won, and HarnessDesk hands its own key
 * over as exactly that; from 0.2.1-alpha.3 a key in the store beats it, so the
 * key HarnessDesk holds is silently unused while the store has one. Found by
 * bisecting 0.2.1-alpha.1 → alpha.3 against a fake endpoint that records the
 * key it is sent (docs/decisions.md). Declared on the `.credentials.yaml`
 * source in both places the secret is spelled — here and the `dsh` template in
 * `agent-registry.ts`, which is the one the runtime and the balance meter
 * actually read; a test holds the two equal.
 */
export const DSH_STORE_FIRST_FROM = '0.2.1-alpha.3'

export const KNOWN_AGENTS: readonly KnownAgent[] = [
  {
    id: 'gemini',
    name: 'Gemini CLI',
    brand: 'geminicli',
    tagline: "Google's Gemini CLI, speaking ACP directly.",
    cli: {
      commands: ['gemini'],
      minVersion: '0.58.0',
      minVersionReason: '`--acp` replaced `--experimental-acp` in 0.58; older builds are started with the old flag.',
    },
    acp: { args: ['--acp'], sharedSessionProcess: true },
    publish: {
      npm: '@google/gemini-cli',
      brew: 'gemini-cli',
      installCommand: 'npm install -g @google/gemini-cli',
      url: 'https://geminicli.com',
    },
    home: {
      path: '~/.gemini',
      credentials: ['oauth_creds.json', 'google_accounts.json'],
      config: ['settings.json'],
      // Measured on 0.59.0: `getAuthTypeFromEnv` chooses the key method from
      // GEMINI_API_KEY and never from GOOGLE_API_KEY, which Gemini reads only
      // inside a method already chosen (Vertex AI's express mode).
      note: 'GEMINI_API_KEY in the environment stands in for the browser sign-in; GOOGLE_API_KEY does only once Vertex AI is chosen.',
    },
    auth: {
      kind: 'browser',
      terminal: 'gemini',
      secrets: [
        {
          env: 'GEMINI_API_KEY',
          label: 'Gemini API key',
          helpUrl: 'https://aistudio.google.com/apikey',
          optional: true,
          description: 'Optional: an API key instead of the Google account sign-in Gemini CLI runs in its own window.',
        },
      ],
      note: 'Gemini CLI signs in from its own interface (`/auth`), opening a browser; NO_BROWSER=true prints the link instead. There is no separate login command.',
    },
  },
  {
    id: 'openclaw',
    name: 'OpenClaw',
    brand: 'openclaw',
    tagline: "OpenClaw's Gateway, through its own ACP bridge.",
    cli: { commands: ['openclaw'], versionArgs: ['--version'] },
    acp: {
      args: ['acp'],
      // The bridge shares stdout with the protocol; the banner and the
      // update notes would corrupt the first frame.
      env: { OPENCLAW_HIDE_BANNER: '1', OPENCLAW_SUPPRESS_NOTES: '1' },
    },
    publish: {
      npm: 'openclaw',
      installCommand: 'npm install -g openclaw',
      url: 'https://docs.openclaw.ai/cli/acp',
    },
    home: {
      path: '~/.openclaw',
      env: 'OPENCLAW_STATE_DIR',
      credentials: ['credentials', 'gateway.token'],
      config: ['openclaw.json'],
      note: '`--profile <name>` isolates a whole second home under ~/.openclaw-<name>; OPENCLAW_CONFIG_PATH moves the config file alone.',
    },
    auth: {
      kind: 'gateway',
      note: 'The bridge signs in to the Gateway, not to a vendor: a token from `gateway.auth.token` in openclaw.json, OPENCLAW_GATEWAY_TOKEN, or --token-file. Model providers are configured in the Gateway.',
    },
    daemon: {
      name: 'the OpenClaw Gateway',
      check: cli('openclaw', 'gateway', 'status', '--json', '--no-probe'),
      start: 'openclaw daemon start',
      note: '`openclaw acp` forwards every prompt to a running Gateway over WebSocket; without one it has nobody to ask.',
    },
    preflight: {
      command: cli('openclaw', 'config', 'validate'),
      remediation:
        'openclaw.json was written by a different OpenClaw version and this one refuses it. `openclaw doctor --fix` migrates the keys it knows; the lines above name the rest.',
    },
    notes: ['Per-session MCP servers are refused by the bridge, so plugin tools do not reach OpenClaw sessions.'],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    brand: 'opencode',
    tagline: 'The open-source coding agent, speaking ACP directly.',
    cli: {
      commands: ['opencode'],
      paths: ['~/.opencode/bin/opencode'],
    },
    acp: { args: ['acp'] },
    publish: {
      npm: 'opencode-ai',
      brew: 'opencode',
      selfUpdate: 'opencode upgrade',
      installCommand: 'curl -fsSL https://opencode.ai/install | bash',
      url: 'https://opencode.ai/docs/cli/',
    },
    home: {
      path: '~/.local/share/opencode',
      env: 'XDG_DATA_HOME',
      envSubpath: 'opencode',
      credentials: ['auth.json'],
      config: ['~/.config/opencode/opencode.json'],
      note: 'Config and data are two XDG folders: OPENCODE_CONFIG names a config file, OPENCODE_CONFIG_DIR a config folder; auth.json sits under XDG_DATA_HOME.',
    },
    auth: {
      kind: 'terminal',
      /* No `status` command — #749. `opencode auth list` is a *provider*
         listing, not a status: it draws a box of names and counts
         ("┌ Credentials …/auth.json │ ● OpenCode Zen api └ 1 credentials")
         with no `loggedIn`, no address and no sentence, so it never parsed
         as an account and OpenCode read as signed out however many
         providers it had. Worse, a declared status *replaces* the session
         observation, so the one piece of evidence the desk did have was
         suppressed: every OpenCode conversation opened onto "Sign in to
         OpenCode" instead of a composer. Measured on opencode 1.18.30 —
         `auth list` has no `--json`, so there is nothing here to parse.
         The record it draws that box from is read directly instead; see
         `openCodeIdentity` in `identity.ts`. */
      terminal: 'opencode auth login',
      /* Measured on opencode 2.0.32 on 2026-10-17 (#1776): with
         XDG_DATA_HOME set, a Console sign-in from `opencode auth login`
         wrote nothing under it. A new active row appeared in the default
         home's `opencode.db` instead, because 2.x hands the sign-in to its
         launchd service (`opencode serve --service`), which keeps the
         default home. */
      terminalIgnoresHome: 'This row keeps its own XDG_DATA_HOME, and `opencode auth login` cannot sign it in: OpenCode 2 hands a terminal sign-in to its background service, which signs in the default home. Remove XDG_DATA_HOME from the row to use the default sign-in.',
      note: 'Providers are added one at a time with `opencode auth login`, which asks in the terminal; Claude Pro/Max, ChatGPT and Copilot sign in through a browser from there, the rest take an API key.',
    },
  },
  {
    id: 'cline',
    name: 'Cline',
    brand: 'cline',
    tagline: "Cline's CLI, speaking ACP directly.",
    cli: { commands: ['cline'] },
    acp: { args: ['--acp'] },
    publish: {
      npm: 'cline',
      selfUpdate: 'cline --update',
      installCommand: 'npm install -g cline',
      url: 'https://docs.cline.bot/cline-cli/overview',
    },
    home: {
      path: '~/.cline',
      credentials: ['data'],
      config: ['data'],
      note: '`--config <dir>` and `--data-dir <dir>` move the folder per run; there is no environment variable for it.',
    },
    auth: {
      kind: 'terminal',
      terminal: 'cline auth',
      secrets: [
        {
          env: 'CLINE_API_KEY',
          label: 'Cline API key',
          helpUrl: 'https://app.cline.bot',
          optional: true,
          description: 'Optional: a Cline account key instead of the terminal sign-in.',
        },
      ],
      note: '`cline auth` runs the same flow as the editor extension — a Cline account, ClinePass, or a provider key — and saves what it gets under ~/.cline for every later run.',
    },
  },
  {
    id: 'hermes',
    name: 'Hermes Agent',
    brand: 'hermesagent',
    tagline: "Nous Research's Hermes Agent, speaking ACP directly.",
    cli: {
      commands: ['hermes'],
      paths: ['~/.local/bin/hermes', '/usr/local/bin/hermes'],
      versionArgs: ['--version'],
    },
    acp: { args: ['acp'] },
    publish: {
      pypi: 'hermes-agent',
      selfUpdate: 'hermes update',
      installCommand: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash',
      url: 'https://hermes-agent.nousresearch.com/docs',
    },
    home: {
      path: '~/.hermes',
      env: 'HERMES_HOME',
      credentials: ['.env'],
      config: ['config.yaml'],
      note: "The installer keeps the code under $HERMES_HOME/hermes-agent and links the command into ~/.local/bin; data, config and sessions stay in $HERMES_HOME.",
    },
    auth: {
      kind: 'terminal',
      terminal: 'hermes setup',
      note: 'Providers are configured with `hermes setup` (or `hermes model`); ACP mode reads the same ~/.hermes/.env and config.yaml, and advertises a terminal auth method for first runs.',
    },
  },
  {
    id: 'codebuddy-code',
    name: 'CodeBuddy Code',
    brand: 'codebuddy',
    tagline: "Tencent Cloud's CodeBuddy Code, speaking ACP directly.",
    cli: { commands: ['codebuddy', 'cbc'] },
    acp: { args: ['--acp'] },
    publish: {
      npm: '@tencent-ai/codebuddy-code',
      selfUpdate: 'codebuddy update',
      installCommand: 'npm install -g @tencent-ai/codebuddy-code',
      url: 'https://www.codebuddy.cn/cli/',
    },
    home: {
      path: '~/.codebuddy',
      env: 'CODEBUDDY_CONFIG_DIR',
      credentials: ['.credentials.json'],
      config: ['settings.json', 'settings.local.json'],
    },
    auth: {
      kind: 'terminal',
      terminal: 'codebuddy',
      secrets: [
        {
          env: 'CODEBUDDY_API_KEY',
          label: 'CodeBuddy API key',
          helpUrl: 'https://www.codebuddy.cn/cli/',
          optional: true,
          description: 'Optional: an API key instead of the in-app `/login`.',
        },
      ],
      note: 'CodeBuddy signs in from its own interface with `/login`, opening a browser; CODEBUDDY_API_KEY in the environment stands in for it.',
    },
    notes: ['`codebuddy install` fetches a native build; the npm package and the native build report the same version.'],
  },
  {
    id: 'kimi',
    name: 'Kimi CLI',
    brand: 'kimi',
    tagline: "Moonshot AI's Kimi CLI, speaking ACP directly.",
    cli: {
      commands: ['kimi'],
      paths: ['~/.local/bin/kimi', '~/.kimi-code/bin/kimi'],
    },
    acp: { args: ['acp'] },
    publish: {
      pypi: 'kimi-cli',
      installCommand: 'curl -LsSf https://code.kimi.com/install.sh | bash',
      url: 'https://moonshotai.github.io/kimi-cli/',
    },
    home: {
      path: '~/.kimi',
      credentials: ['credentials'],
      config: ['config.toml'],
      note: 'Two generations ship under one name: `kimi-cli` (Python, `uv tool install kimi-cli`, under ~/.local/bin) and Kimi Code (a native binary under ~/.kimi-code). The installer now offers the new one and takes KIMI_CLI_FORCE_OLD=1 for the old.',
    },
    auth: {
      kind: 'terminal',
      terminal: 'kimi',
      secrets: [
        {
          env: 'KIMI_API_KEY',
          label: 'Moonshot API key',
          helpUrl: 'https://platform.moonshot.ai/console/api-keys',
          optional: true,
          description: 'Optional: a platform key instead of the in-app `/login`.',
        },
      ],
      note: 'Kimi signs in from its own interface with `/login`: the Kimi Code plan opens a browser, other platforms take an API key.',
    },
  },
  {
    id: 'pi-acp',
    name: 'pi',
    brand: 'pi',
    tagline: 'The pi coding agent, through the pi-acp adapter.',
    cli: {
      commands: ['pi'],
      minVersion: '0.80.4',
      minVersionReason: 'pi-acp drives `pi --mode rpc`, which pi gained in 0.80.4.',
    },
    acp: {
      args: [],
      bridge: {
        command: 'npx',
        args: ['-y', 'pi-acp@0.0.35'],
        executableEnv: 'PI_ACP_PI_COMMAND',
      },
    },
    publish: {
      npm: '@earendil-works/pi-coding-agent',
      installCommand: 'npm install -g @earendil-works/pi-coding-agent',
      url: 'https://pi.dev',
    },
    home: {
      path: '~/.pi/agent',
      env: 'PI_CODING_AGENT_DIR',
      credentials: ['auth.json'],
      config: ['models.json', 'settings.json'],
      note: 'pi moved from @mariozechner/pi-coding-agent to @earendil-works/pi-coding-agent; the old package is deprecated and stops at 0.73, below what pi-acp needs.',
    },
    auth: {
      kind: 'terminal',
      terminal: 'pi',
      note: 'pi signs in per provider from its own interface (`/login`), or reads provider keys such as ANTHROPIC_API_KEY from the environment; pi-acp reuses that setup and offers a terminal sign-in of its own (`pi-acp --terminal-login`).',
    },
  },
  {
    id: 'grok-build',
    name: 'Grok Build',
    brand: 'grok',
    tagline: "xAI's Grok Build, speaking ACP over its stdio agent.",
    cli: {
      commands: ['grok'],
      unifiedAlias: 'cursor-agent',
      paths: ['~/.grok/bin/grok', '~/.local/bin/grok', '~/.local/bin/cursor-agent'],
      versionArgs: ['version'],
    },
    acp: { args: ['agent', 'stdio'] },
    publish: {
      npm: '@xai-official/grok',
      selfUpdate: 'grok update',
      installCommand: 'npm install -g @xai-official/grok',
      url: 'https://x.ai/cli',
    },
    home: {
      path: '~/.grok',
      env: 'GROK_HOME',
      credentials: ['credentials'],
      config: ['config.toml'],
      note: 'The npm package is a trampoline: the native binary lives under $GROK_HOME/bin, which `grok update` replaces in place.',
    },
    auth: {
      kind: 'device-code',
      login: cli('grok', 'login', '--device-auth'),
      logout: cli('grok', 'logout'),
      secrets: [
        {
          env: 'XAI_API_KEY',
          label: 'xAI API key',
          helpUrl: 'https://console.x.ai',
          optional: true,
          description: 'Optional: an API key instead of the Grok sign-in.',
        },
      ],
      note: '`grok login` opens auth.x.ai in a browser; `--device-auth` prints a code and a link instead, which is the headless flow.',
    },
    notes: ["npm's `latest` tag for @xai-official/grok lags the newest release by several versions; the registry pins a version the tag does not name."],
  },
  {
    id: 'github-copilot-cli',
    name: 'GitHub Copilot',
    brand: 'githubcopilot',
    tagline: "GitHub's Copilot CLI, speaking ACP directly.",
    cli: {
      // No `versionArgs`: plain `--version` answers, though with a sentence
      // rather than a number — "GitHub Copilot CLI 1.0.84-5.", then a second
      // line inviting `copilot update`. The probe takes the first line with a
      // release in it and `versionIn` reads the release out of that.
      commands: ['copilot'],
    },
    acp: { args: ['--acp'] },
    publish: {
      npm: '@github/copilot',
      // The *cask*, and the distinction is not cosmetic: `brew install
      // copilot` is a different program — AWS's ECS Copilot, deprecated with
      // an archived upstream — so the token that names this agent to Homebrew
      // is `copilot-cli`, and the road it came by makes the upgrade
      // `brew upgrade --cask copilot-cli`. See `readChannel`.
      brew: 'copilot-cli',
      selfUpdate: 'copilot update',
      installCommand: 'npm install -g @github/copilot',
      url: 'https://docs.github.com/copilot/how-tos/copilot-cli',
    },
    home: {
      path: '~/.copilot',
      env: 'COPILOT_HOME',
      // Nothing here by default: `copilot login` puts the token in the OS
      // credential store, and only writes one into this folder if the
      // keychain is unavailable *and* the person answers yes to being asked
      // (the `storeTokenPlaintext` setting).
      credentials: [],
      config: ['config.json', 'settings.json', 'mcp-config.json'],
      note: "COPILOT_HOME moves the whole folder; `config.json` is the CLI's own file and `settings.json` the person's. The downloaded release does not live here — it is cached per platform under ~/Library/Caches/copilot on macOS, $XDG_CACHE_HOME/copilot elsewhere.",
    },
    auth: {
      kind: 'terminal',
      terminal: 'copilot login',
      secrets: [
        {
          env: 'COPILOT_GITHUB_TOKEN',
          label: 'GitHub token',
          helpUrl: 'https://github.com/settings/personal-access-tokens',
          optional: true,
          description: 'Optional: a fine-grained token with the Copilot Requests permission, instead of the terminal sign-in. Classic ghp_ tokens are refused.',
        },
      ],
      note: '`copilot login` opens a browser on a desktop and falls back to a device code where there is none; COPILOT_GITHUB_TOKEN, GH_TOKEN and GITHUB_TOKEN are read in that order and outrank a stored credential. The ACP server offers one method, `copilot-login`, whose own terminal-auth note names the same command.',
    },
    notes: [
      'Both roads install a launcher, not the agent: the Homebrew cask and the npm package each fetch the release for this platform on first run and update it in place, so `--version` reports the cached release and runs ahead of the version the cask folder and npm `latest` are pinned at. Measured 2026-09-12: a cask recorded as 1.0.83 running 1.0.84-5. COPILOT_AUTO_UPDATE=false stops it.',
    ],
  },
  {
    id: 'antigravity-acp',
    name: 'Antigravity',
    // The registry's name for it, which every download row carries.
    formerNames: ['Google Antigravity'],
    brand: 'antigravity',
    tagline: "Google's Antigravity agent, through its own ACP server.",
    cli: {
      commands: ['agy_acp_server'],
      paths: ['~/.antigravity/antigravity/bin/agy_acp_server', '~/.antigravity-ide/antigravity-ide/bin/agy_acp_server'],
      // `agy` is the IDE's command line, a separate download with its own
      // sign-in; only `agy_acp_server` is measured to speak ACP and to
      // answer sign-out (#749), so HarnessDesk runs that and never `agy`.
      sibling: { command: 'agy', why: 'agy is Antigravity\u2019s own command line, a separate program with its own sign-in; HarnessDesk runs the ACP server, which is a download of its own.' },
    },
    acp: { args: [] },
    publish: {
      installCommand: 'Add it from the ACP registry; the server is a download from dl.google.com.',
      url: 'https://antigravity.google/docs',
    },
    home: {
      // Measured 2026-09-09: the server writes `settings.json` (`auth.type`)
      // and `conversations/` here, beside — not inside — the IDE's folder.
      path: '~/.gemini/antigravity-acp',
      // `GEMINI_HOME` is the `.gemini` folder itself, measured 2026-09-09.
      env: 'GEMINI_HOME',
      // Where there is no keychain. On macOS the token is in the keychain,
      // and the server never reads Gemini CLI's `google_accounts.json`.
      credentials: ['acp_token.json'],
      config: ['settings.json'],
      // And a home alone does not separate two Google accounts on macOS:
      // pointed at an empty folder, the server still refreshes the last
      // account's token out of the keychain and opens a session as it
      // (#749, measured 2026-09-17). `AGY_ACP_FORCE_FILE_STORAGE=1` is what
      // moves the token into the home instead, and with it a `GEMINI_HOME` of
      // its own is an account of its own — measured with two Google accounts
      // on 2026-10-17, and how the desk makes a second one.
      note: 'The server is not part of the Antigravity IDE bundle; the registry download is the only copy, and its Google sign-in is its own — neither the IDE’s nor the agy CLI’s keychain session counts. On macOS the token is in the keychain unless AGY_ACP_FORCE_FILE_STORAGE=1 moves it into antigravity-acp/acp_token.json under GEMINI_HOME.',
    },
    auth: {
      kind: 'browser',
      /* No commands here, deliberately — #749. `agy` is the IDE's CLI, a
         separate download from the ACP server this row runs, and neither
         verb it offers does the job: `agy --print /help` prints the command
         list and exits 0 without starting any sign-in, so the desk reported
         a sign-in that never happened, and `agy --print /logout` exits 2
         every time, because print mode refuses a command whose effect
         outlives the run and clearing credentials is exactly that. Measured
         on agy 1.2.4.
         The server answers for itself instead: it opens the Google flow on
         first use, and it declares ACP's own `logout` in its capabilities,
         which is what `runtime/logout` drives. See `AcpRuntime.logout`.
         Of the four methods it declares, two cannot be pressed (#1760):
         `gemini-api-key` reads GEMINI_API_KEY from the server's environment
         (refused with -32602 without it; with it, `authenticate` succeeds and
         is remembered as `auth.type`), so it is the key field below; and
         `agent-platform` needs a key or a project and location, which is a
         step in the agent's own setup. Measured on agy_acp_server 1.1.1,
         2026-10-17, in an empty scratch home. */
      secrets: [
        {
          env: 'GEMINI_API_KEY',
          label: 'Gemini API key',
          helpUrl: 'https://aistudio.google.com/apikey',
          optional: true,
          acpMethod: 'gemini-api-key',
          description: 'Optional: a Gemini Developer API key instead of the Google sign-in.',
        },
      ],
      acpMethodDescriptions: {
        'oauth-business': 'Uses an organization’s Google Cloud project and Gemini Enterprise setup.',
      },
      acpMethodNotes: {
        'agent-platform':
          'Set GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_LOCATION (or GOOGLE_API_KEY) in the agent’s environment, or gcp.project and gcp.location in its settings.json, then start it again.',
      },
      note: 'The server opens a Google sign-in in the browser on first use; signing out goes through ACP’s own logout, which the server answers. The `agy` CLI is a different program and cannot do either.',
    },
  },
  {
    id: 'claude-code',
    name: 'Claude',
    coAuthor: { name: 'Claude', email: 'noreply@anthropic.com' },
    brand: 'claudecode',
    tagline: "Anthropic's coding agent, through HarnessDesk's claude-acp bridge.",
    cli: {
      commands: ['claude'],
      paths: ['~/.local/bin/claude', '~/.claude/local/claude'],
    },
    acp: {
      args: [],
      bridge: {
        command: 'claude-acp', args: [], executableEnv: 'CLAUDE_CODE_EXECUTABLE', executableVersionEnv: 'CLAUDE_ACP_CLI_VERSION',
        // The Agent SDK the bridge runs ships Claude Code per platform, and its manifest says which version.
        embedded: { package: '@anthropic-ai/claude-agent-sdk', binary: 'claude', versionField: 'claudeCodeVersion' },
      },
    },
    publish: {
      npm: '@anthropic-ai/claude-code',
      selfUpdate: 'claude update',
      installCommand: 'npm install -g @anthropic-ai/claude-code',
      url: 'https://docs.anthropic.com/claude-code',
    },
    home: {
      path: '~/.claude',
      env: 'CLAUDE_CONFIG_DIR',
      credentials: ['.credentials.json'],
      config: ['settings.json'],
    },
    auth: {
      kind: 'browser',
      status: cli('claude', 'auth', 'status'),
      // The prompt `claude auth login` prints beside its link and then reads
      // its input for: a browser that cannot reach the command's own callback
      // shows a code to paste instead. Read from 2.1.258's own source.
      login: { ...cli('claude', 'auth', 'login'), pasteCode: CLAUDE_PASTE_PROMPT, pasteCodeRejected: CLAUDE_PASTE_REJECTED },
      logout: cli('claude', 'auth', 'logout'),
      note: '`claude auth login` prints the sign-in link and exits when the browser comes back; when the page shows a code instead, the desk asks for it and hands it to the command.',
    },
  },
  {
    id: 'cursor',
    name: 'Cursor',
    coAuthor: { name: 'Cursor Agent', email: 'cursoragent@cursor.com' }, // hd-secrets-ok: Cursor's public bot address.
    brand: 'cursor',
    tagline: "Cursor's CLI agent, through HarnessDesk's cursor-acp bridge.",
    cli: {
      commands: ['cursor-agent'],
      unifiedAlias: 'grok',
      paths: ['~/.local/bin/cursor-agent', '~/.grok/bin/grok', '~/.local/bin/grok'],
      versionDirectory: '~/.local/share/cursor-agent/versions',
    },
    acp: { args: [], bridge: { command: 'cursor-acp', args: [], executableEnv: 'CURSOR_ACP_COMMAND' } },
    publish: {
      selfUpdate: 'cursor-agent update',
      installCommand: 'curl https://cursor.com/install -fsS | bash',
      url: 'https://cursor.com/docs/cli',
    },
    home: {
      path: '~/.cursor',
      credentials: [],
      config: ['cli-config.json'],
    },
    auth: {
      kind: 'browser',
      status: cli('cursor-agent', 'status'),
      login: { command: 'cursor-agent', args: ['login'], env: { NO_OPEN_BROWSER: '1' }, anyDevice: true },
      logout: cli('cursor-agent', 'logout'),
      note: '`cursor-agent login` prints the link with NO_OPEN_BROWSER=1 and exits when signed in.',
    },
    notes: [
      'The Homebrew cask `cursor-cli` leaves a `/opt/homebrew/bin/cursor-agent` that is months behind the self-updating `~/.local/bin` copy, and one such copy hung on `--version` — which is why a copy that does not answer is never chosen.',
    ],
  },
  {
    id: 'dsh',
    name: 'DeepSeek',
    brand: 'deepseek',
    tagline: "DeepSeek's agent harness, speaking ACP directly.",
    cli: { commands: ['dsh'] },
    // Empty on purpose: `--profile acp` is the template's own default
    // (`agent-registry.ts`'s `dsh` template sets it on a fresh row), but
    // `known.acp.args` is what `InstallService.launchFor` corrects a row's
    // own args against — a non-empty base here would replace a person's own
    // `--profile <custom>` with `acp` every time the agent starts. Leaving
    // it empty means `extendedArgs` never has a base to fall back to, so a
    // row's own args survive byte-identical (#1028's review, P1).
    acp: { args: [] },
    publish: {
      npm: '@deepseek-ai/dsh',
      installCommand: 'npm install -g @deepseek-ai/dsh',
    },
    home: {
      path: '~/.dsh',
      env: 'DSH_HOME',
      credentials: ['.credentials.yaml'],
      config: ['cordis.patch.yml', 'profiles/acp/cordis.patch.yml'],
    },
    auth: {
      kind: 'api-key',
      secrets: [
        {
          env: 'DEEPSEEK_API_KEY',
          label: 'DeepSeek API key',
          helpUrl: 'https://platform.deepseek.com/api_keys',
          description: 'DeepSeek authenticates with a provider key rather than a browser sign-in.',
          alsoAt: [
            { path: '${DSH_HOME:-~/.dsh}/.credentials.yaml', format: 'yaml', label: "DeepSeek's own store (.credentials.yaml in its home)", outranksEnvFrom: DSH_STORE_FIRST_FROM },
            { path: '${DSH_HOME:-~/.dsh}/.env', format: 'dotenv', label: '.env in its home' },
          ],
        },
      ],
      note: 'DeepSeek authenticates with a provider key rather than a browser sign-in; there is no separate login command.',
    },
  },
  {
    id: 'devin',
    name: 'Devin',
    brand: 'devin',
    tagline: "Cognition's Devin CLI, speaking ACP directly.",
    cli: { commands: ['devin'], paths: ['~/.local/bin/devin', '~/.devin/bin/devin'] },
    acp: { args: ['acp'] },
    publish: {
      selfUpdate: 'devin update',
      installCommand: 'curl -fsSL https://devin.ai/install.sh | bash',
      url: 'https://devin.ai/docs/cli',
    },
    home: {
      path: '~/.devin',
      credentials: ['credentials.json'],
      config: ['config.json'],
    },
    auth: {
      kind: 'browser',
      status: cli('devin', 'auth', 'status'),
      terminal: 'devin auth login',
      login: cli('devin', 'auth', 'login'),
      logout: cli('devin', 'auth', 'logout'),
      note: '`devin auth login` opens a browser sign-in and exits when complete.',
    },
  },
]

export const isUnifiedGrokVersion = (version: string | null | undefined): boolean =>
  /(?:^|\s)\[unified\](?:\s|$)/i.test(version ?? '')

export const unifiedGrokSignIn = 'Use the sign-in method offered by the agent, a device code, or an API key.'

export const knownAgent = (id: string): KnownAgent | undefined =>
  KNOWN_AGENTS.find((agent) => agent.id === id)

/**
 * The name to show for a row or a listing: the desk's own where the one
 * given is a name it has retired for this agent, the one given otherwise.
 * See `KnownAgent.formerNames`.
 */
export const currentNameOf = (known: Pick<KnownAgent, 'name' | 'formerNames'> | undefined, name: string): string =>
  known?.formerNames?.includes(name) ? known.name : name

/** The known agent a CLI name belongs to, for rows that name only a command. */
export const knownAgentByCommand = (command: string): KnownAgent | undefined => {
  const name = command.replace(/\.(?:exe|cmd|bat|com)$/i, '').toLowerCase()
  return KNOWN_AGENTS.find((agent) => agent.cli.commands.some((cmd) => cmd.toLowerCase() === name))
}
