import type { RuntimeId, SessionId, TurnId } from './ids.js'
import type { PluginInstallRecord } from './plugin-updates.js'

/**
 * The extension vocabulary.
 *
 * This is to the extension plane what `AgentEvent` is to the agent plane: the
 * neutral shape that lets an extension kernel and an agent runtime cooperate
 * without either learning about the other. A Cordis plugin produces
 * contributions; an adapter projects them into whatever its runtime understands.
 *
 * Everything here is **serialisable**. Executors live beside contributions in
 * the host registry, keyed by id, so the same descriptor can be shown in the UI,
 * sent over the wire, and handed to an adapter without carrying a closure.
 */

declare const brand: unique symbol
type Branded<T, B extends string> = T & { readonly [brand]: B }

/** One loaded plugin. Distinct from its identity: the same plugin can load twice. */
export type PluginInstanceId = Branded<string, 'PluginInstanceId'>
export type ContributionId = Branded<string, 'ContributionId'>

export const pluginInstanceId = (value: string): PluginInstanceId =>
  value as PluginInstanceId
export const contributionId = (value: string): ContributionId => value as ContributionId

// ------------------------------------------------------------------- scoping

/**
 * Where a contribution applies.
 *
 * Narrower than global on purpose: a plugin should be able to expose a tool only
 * inside one repository, only to one agent, or only for the turn that is running
 * — without the host having to special-case any of those.
 */
export type CapabilityScope =
  | { readonly kind: 'global' }
  | { readonly kind: 'workspace'; readonly root: string }
  | { readonly kind: 'agent'; readonly runtime: RuntimeId }
  | { readonly kind: 'session'; readonly sessionId: SessionId }
  | { readonly kind: 'turn'; readonly sessionId: SessionId; readonly turnId: TurnId }

export const GLOBAL_SCOPE: CapabilityScope = { kind: 'global' }

/**
 * Where the host puts a call: a shell root, optionally kept in its own checkout instead of the open workspace. Or
 * nowhere, and why: what needs a folder answers with that sentence, and everything else runs. It is never the folder
 * that happens to be open.
 */
export type WorkspaceAdmission = string | { readonly root: string; readonly enterCheckout: boolean } | { readonly noPlace: string }

/** Context a scope is tested against when deciding what is currently in force. */
export interface ScopeQuery {
  readonly workspaceRoot?: string
  /** Host admission only; replaced along with workspaceRoot before plugins receive a call. */
  readonly enterCheckout?: boolean
  /** Host admission only, like `enterCheckout`: why this call has no folder. */
  readonly noPlace?: string
  readonly runtime?: RuntimeId
  readonly sessionId?: SessionId
  readonly turnId?: TurnId
}

export const scopeApplies = (scope: CapabilityScope, query: ScopeQuery): boolean => {
  switch (scope.kind) {
    case 'global':
      return true
    case 'workspace':
      return query.workspaceRoot === scope.root
    case 'agent':
      return query.runtime === scope.runtime
    case 'session':
      return query.sessionId === scope.sessionId
    case 'turn':
      return query.sessionId === scope.sessionId && query.turnId === scope.turnId
  }
}

// -------------------------------------------------------------- contributions

export interface ContributionBase {
  readonly id: ContributionId
  /** The plugin instance that registered this, and whose disposal withdraws it. */
  readonly owner: PluginInstanceId
  /**
   * Bumped whenever the owner's contribution set is rebuilt. Adapters swap a
   * whole revision at once, so a reloading plugin is never half-exposed.
   */
  readonly revision: number
  readonly scope: CapabilityScope
}

/** JSON Schema, kept opaque: runtimes validate it, HarnessDesk only forwards it. */
export type JsonSchema = Readonly<Record<string, unknown>>

export interface ToolContribution extends ContributionBase {
  readonly kind: 'tool'
  /** Namespaced so two plugins can both offer `search` without colliding. */
  readonly namespace: string
  /**
   * What the namespace is for, said to the agent once for all its tools: the
   * owning plugin's `toolsDescription`. Absent, a runtime says whose tools
   * they are.
   */
  readonly namespaceDescription?: string
  readonly name: string
  /** Short human label for screens that show the description as a second line. */
  readonly title?: string
  readonly description: string
  readonly inputSchema: JsonSchema
  /** Ask the user before every call, regardless of the plugin's granted permissions. */
  readonly requiresApproval?: boolean
  /**
   * The declared action this tool performs (`PluginAction.id`). The host decides every call by the project's mode
   * for that action before the plugin sees it; a name the plugin did not declare is asked about every time.
   */
  readonly action?: string
}

/** Points in the agent's loop a plugin can observe or veto. */
export type HookEvent = 'preToolUse' | 'postToolUse' | 'preTurn' | 'postTurn'

export interface HookContribution extends ContributionBase {
  readonly kind: 'hook'
  readonly event: HookEvent
  /** Restricts the hook to matching tool names; absent means every tool. */
  readonly match?: readonly string[]
  /** Lower runs first. Hooks at the same priority run in registration order. */
  readonly priority: number
  /** Hard deadline in ms. A hook that overruns is skipped, never allowed to hang a turn. */
  readonly timeoutMs: number
}

/**
 * Makes a context provider pickable from the composer. A provider with a
 * chip is resolved only when the user attaches it — never folded into every
 * turn — and a pasted text matching `match` becomes the chip outright.
 */
export interface ContextChip {
  readonly description?: string
  /** Set when the provider needs a reference (a URL, a number); shown as the placeholder. */
  readonly prompt?: string
  /** A regular-expression source matched against pasted text. */
  readonly match?: string
  /** The context source's mark in the composer's Add menu. */
  readonly icon?: ContextChipIcon
  /** The provider can list references through `context/suggest`. */
  readonly suggests?: boolean
  /** Offer this chip only in a conversation that belongs to a Team. */
  readonly requiresTeam?: boolean
}

export interface ContextSuggestion {
  readonly ref: string
  readonly title: string
  readonly detail?: string
  readonly state?: string
}

/** Small semantic vocabulary for context-chip marks; unknown or omitted marks use the form default. */
export type ContextChipIcon = 'image' | 'diff' | 'issue' | 'check' | 'terminal' | 'team'

/**
 * A picture a context chip resolved to — a screenshot, mostly. Text remains
 * the lingua franca: the image travels beside `text`, and only to agents
 * that declare `imageInput`; everyone else gets the text alone.
 */
export interface ContextImage {
  /** A data: URL, self-contained — the same form the composer's own image tiles take. */
  readonly dataUrl: string
  readonly name?: string
}

/** Instructions or reference material folded into a turn. Not a tool call. */
export interface ContextContribution extends ContributionBase {
  readonly kind: 'context'
  readonly label: string
  /** `instructions` prepends to the system prompt; `resource` is referenceable material. */
  readonly form: 'instructions' | 'resource'
  readonly mimeType?: string
  readonly chip?: ContextChip
}

export interface CommandContribution extends ContributionBase {
  readonly kind: 'command'
  /** Without the leading slash. */
  readonly name: string
  readonly description: string
  readonly argumentHint?: string
  /**
   * The declared action (manifest `actions`) this command performs. A panel
   * control that names it (a button, a tree row, a code block's save) asks
   * the person first, with the action's sentence, on the desk and on a phone
   * alike, and runs only after a yes to the step as it still is.
   */
  readonly action?: string
}

/** A plugin's YAML flow. The host parses it before it can be run. */
export interface FlowContribution extends ContributionBase {
  readonly kind: 'flow'
  readonly name: string
  readonly source: string
}

/**
 * A kind of long work a plugin can run in the background (`ctx.jobs.define`).
 * The host owns each job started from it: its record, its log and its Stop.
 * An agent starts one through the start tool the host registers beside it,
 * and is answered with the job's id at once. See `plugin-jobs.ts`.
 */
export interface JobContribution extends ContributionBase {
  /** The provider's declared action required immediately before this job in a Flow. */
  readonly flowAction?: string
  readonly kind: 'job'
  /** The kind's name; the start tool is named after it. */
  readonly name: string
  readonly title: string
  readonly description?: string
  readonly inputSchema: JsonSchema
}

/**
 * The panel areas a contributed view may be docked into.
 *
 * A `UiSlot` is a fixed place inside a screen — a row in the composer, a
 * section in Settings — and a contribution that names one is drawn there and
 * nowhere else. An area is different in kind: it is a *panel*, which the person
 * can move between areas, expand, collapse and close. A contribution declares
 * the areas it supports and the renderer holds it to that list, so a plugin can
 * say "my panel belongs on an edge, never in the editor grid" and be believed.
 *
 * The first entry is where it opens when nothing says otherwise.
 */
export type UiArea = 'sidebar' | 'main' | 'right' | 'bottom'

/**
 * The areas a *contribution* may ask for: every area except `main`.
 *
 * `UiArea` stays the renderer's full vocabulary because the workbench has to
 * name main to lay it out. What narrows is the request: main holds a
 * conversation or a room and nothing else, so a plugin that could ask for it
 * would be asking for the one answer that is always no — and every shape of
 * that no (a refusal, a silent downgrade to the right edge, a menu item that
 * does nothing) is worse for the author than the request being unrepresentable.
 * A rule that cannot be written cannot be broken, and cannot rot into a check
 * somebody forgets to run.
 */
export type UiDock = Exclude<UiArea, 'main'>

/** Named mount points the renderer exposes. Extending this extends the UI surface. */
export type UiSlot =
  | 'sidebar.panel'
  | 'sidebar.header'
  | 'composer.row'
  | 'composer.action'
  | 'conversation.hero'
  | 'conversation.item'
  | 'session.header'
  | 'details.tab'
  | 'settings.section'
  | 'status.bar'

/**
 * Where a person can be sent, and what runs when they get there.
 *
 * Every interactive part of a block is one of these: never a callback, never
 * a handler, because neither survives JSON. A `command` is the name of a
 * command *contribution*, so it runs in the plugin host under the plugin's
 * permissions and not in the window.
 */
export interface UiAction {
  readonly label: string
  readonly command: string
  readonly argument?: string
}

/** One node of a `tree` block. Recursive, so it is named rather than inlined. */
export interface UiTreeNode {
  readonly label: string
  readonly hint?: string
  /** Renders open. Absent means closed; the person's own toggling wins after. */
  readonly expanded?: boolean
  readonly children?: readonly UiTreeNode[]
  /** Clicking the row runs this. A node without one is a label. */
  readonly action?: UiAction
}

/**
 * A range a plugin wants marked in a `code` block, and what to say about it.
 *
 * Lines are 1-based and inclusive, which is how every compiler, linter and
 * stack trace a plugin will be reading from already counts them. Converting
 * at the boundary is one subtraction; converting in every plugin is a bug
 * per plugin.
 */
export interface UiDecoration {
  readonly fromLine: number
  readonly toLine?: number
  readonly severity: 'error' | 'warning' | 'info' | 'hint'
  readonly message?: string
}

/**
 * The component vocabulary plugins compose from.
 *
 * A plugin never hands the renderer code — it hands *data* shaped as blocks,
 * and the renderer's own components draw them. The first four cover what a
 * panel is for: prose, facts, rows, and actions.
 *
 * The five below cover what a panel could not say at all. A plugin that has
 * read a file, computed a table, walked a directory or produced a patch had
 * one way to show it — `markdown`, with a fence — which meant no
 * highlighting, no columns that align, no folding, and no way to point at
 * line 41. Each of these is a shape the renderer already draws somewhere
 * else in the app; the vocabulary is how a plugin reaches it.
 *
 * The rule they are all built to is the old one, unchanged: **data in, and
 * every interaction is a named command**. Nothing here carries a function,
 * and an editable `code` block is not an exception — it reports what was
 * typed by running a command with the text, exactly as a button does.
 */
export type UiBlock =
  | { readonly type: 'markdown'; readonly text: string }
  | {
      readonly type: 'keyValue'
      readonly entries: readonly { readonly label: string; readonly value: string }[]
    }
  | {
      readonly type: 'list'
      readonly items: readonly {
        readonly label: string
        readonly hint?: string
        /** Renders a completion tick, for todo-shaped lists. */
        readonly done?: boolean
      }[]
    }
  | {
      readonly type: 'actions'
      readonly actions: readonly (
        | {
            readonly label: string
            /** The name of a command contribution; runs in the plugin host. */
            readonly command: string
            readonly argument?: string
          }
        | {
            readonly label: string
            /**
             * A job kind this plugin defined (`ctx.jobs.define`). The button
             * starts the job as the person's; it runs in the background and
             * shows on Activity's Jobs card.
             */
            readonly job: string
            readonly input?: Readonly<Record<string, unknown>>
          }
      )[]
    }
  /**
   * Source, highlighted by the same editor the file panes use.
   *
   * `language` names the grammar; without one the extension of `path` picks
   * it, which is what a plugin showing a real file already has to hand.
   * `editable` lets the person type, and `onSave` is how what they typed
   * comes back — Cmd+S runs that command with the whole text as its
   * argument. An `editable` block with no `onSave` is read-only in fact, so
   * the renderer treats it as read-only rather than letting someone type
   * into a void.
   */
  | {
      readonly type: 'code'
      readonly text: string
      readonly language?: string
      readonly path?: string
      readonly editable?: boolean
      readonly onSave?: UiAction
      readonly decorations?: readonly UiDecoration[]
      /** Caps the height; the block scrolls past it. Default 24. */
      readonly maxLines?: number
    }
  /**
   * Long prose with headings — a report, a brief, a summary of a run.
   *
   * Distinct from `markdown`, which is a paragraph: this one is navigable.
   * Sections fold, and a section marked `collapsed` starts folded, so a
   * plugin can put the conclusion first and the evidence underneath.
   */
  | {
      readonly type: 'document'
      readonly title?: string
      readonly sections: readonly {
        readonly heading: string
        /** Markdown. */
        readonly text: string
        readonly collapsed?: boolean
      }[]
    }
  /**
   * Columns that line up.
   *
   * Rows are keyed by column, not positional, so adding a column cannot
   * silently shift every row's meaning by one. A cell a row does not carry
   * renders empty rather than throwing.
   */
  | {
      readonly type: 'table'
      readonly columns: readonly {
        readonly key: string
        readonly label: string
        /** `end` for numbers, so decimal points stack. */
        readonly align?: 'start' | 'end'
      }[]
      readonly rows: readonly Readonly<Record<string, string>>[]
      readonly caption?: string
    }
  /** Nesting: a directory, a dependency graph, a plan with sub-tasks. */
  | { readonly type: 'tree'; readonly nodes: readonly UiTreeNode[] }
  /**
   * A patch, drawn by the same view that draws a turn's diff.
   *
   * `wholeFile` says the payload is a file's content rather than a unified
   * diff, and every line reads as an addition — the shape a plugin has when
   * it has generated a file rather than edited one.
   */
  | {
      readonly type: 'diff'
      readonly patch: string
      readonly path?: string
      readonly wholeFile?: boolean
    }
  /**
   * A picture this plugin keeps as an artifact (`ctx.artifacts.put`), by its
   * `artifact:<id>` reference. The desk's window reads the bytes over its own
   * channel; a plugin never hands the window a URL, and a reference to an
   * artifact another plugin made shows nothing.
   */
  | { readonly type: 'image'; readonly artifact: string; readonly alt?: string; readonly caption?: string }
  /** A video artifact, played in place with the platform's controls. As `image`. */
  | { readonly type: 'video'; readonly artifact: string; readonly caption?: string }
  /**
   * How far one piece of work has got: a bar with its label and a figure.
   * `fraction` is 0–1, or null while the plugin cannot say; `value` is the
   * figure as the plugin words it ("42%", "3 of 5"), shown beside the label.
   */
  | { readonly type: 'progress'; readonly label: string; readonly fraction: number | null; readonly value?: string }
  /**
   * One series, as a line or as bars. Data geometry the desk draws from its
   * own colours, never a picture: `points` in order, each a value and an
   * optional label for its place on the axis.
   */
  | {
      readonly type: 'chart'
      readonly kind: 'line' | 'bar'
      readonly label: string
      readonly points: readonly { readonly value: number; readonly label?: string }[]
      /** The figure that says the series in words ("+4.2%"), drawn beside the label. */
      readonly value?: string
    }

/** What a `hd.panel` component renders, carried on the contribution as data. */
export interface UiPanelData {
  readonly title?: string
  readonly blocks: readonly UiBlock[]
}

export interface UiContribution extends ContributionBase {
  readonly kind: 'ui'
  readonly slot: UiSlot
  readonly label: string
  readonly icon?: string
  /** Lower sorts earlier within the slot. */
  readonly order: number
  /**
   * Component identifier resolved by the renderer's registry. Built-in features
   * and plugin-provided components resolve through the same table, which is what
   * keeps the extension path first-class rather than bolted on.
   */
  readonly component: string
  /**
   * What the component renders. JSON only: the plugin updates its
   * panel by re-registering the contribution with new data, which travels the
   * same revision-atomic path every other contribution change does. The
   * render tree is never handed over.
   */
  readonly data?: unknown
  /**
   * Where this may be docked, making it a panel rather than a slot occupant.
   *
   * When present the renderer mounts the contribution as a view in the panel
   * system: it gets a tab, the person can move it between the areas listed
   * here, expand it and close it, and its place is remembered per project.
   * `slot` is then only the fallback for a build that does not know about
   * panels. Absent means the old behaviour — drawn inline in `slot`.
   */
  readonly mounts?: readonly UiDock[]
  /**
   * Where the panel is drawn: always on the desk, and also as a card in the
   * phone app when this lists `phone` (`phone-cards.ts`). Absent is the desk only.
   */
  readonly surfaces?: readonly UiSurface[]
  /** The name the panel's phone card goes by, unique within its plugin; what a note names to open it. */
  readonly card?: string
}

/** Where a plugin's panel may be drawn. The desk always draws it; `phone` adds a card in the phone app. */
export type UiSurface = 'desk' | 'phone'

export interface AgentContribution extends ContributionBase {
  readonly kind: 'agent'
  readonly runtimeId: string
  readonly displayName: string
}

export interface ResourceContribution extends ContributionBase {
  readonly kind: 'resource'
  readonly uri: string
  readonly label: string
  readonly mimeType?: string
}

export type CapabilityContribution =
  | ToolContribution
  | HookContribution
  | ContextContribution
  | CommandContribution
  | UiContribution
  | AgentContribution
  | ResourceContribution
  | JobContribution
  | FlowContribution

export type ContributionKind = CapabilityContribution['kind']

// ------------------------------------------------------------------- plugins

/**
 * A plugin's state on this host, including why it cannot run here before it
 * has a lifecycle of its own.
 */
export type PluginState =
  | { readonly type: 'unavailable'; readonly reason: string }
  | { readonly type: 'pending'; readonly waitingFor: readonly string[] }
  | { readonly type: 'loading'; readonly message?: string }
  | { readonly type: 'active' }
  | { readonly type: 'failed'; readonly message: string }
  | { readonly type: 'unloading' }
  | { readonly type: 'disposed' }

export type PluginSource =
  /** Ships with HarnessDesk. */
  | { readonly kind: 'builtin' }
  | { readonly kind: 'local'; readonly path: string }
  /**
   * From npm. `version` and `integrity` are what was installed, as `npm pack` reported them: a lasting yes is tied to
   * them, so a different copy of the package is asked about again.
   */
  | { readonly kind: 'npm'; readonly specifier: string; readonly version?: string; readonly integrity?: string }
  /**
   * From a git repository, fetched by the host at a tag or a commit (`plugin-updates.ts`). `url` is the repository,
   * `ref` the tag or commit the person named, `commit` the full commit installed, and `directory` where the plugin is
   * inside the repository, when it is not at its root.
   */
  | { readonly kind: 'git'; readonly url: string; readonly ref: string; readonly commit: string; readonly directory?: string }
  /** A DeepSeek Harness plugin running under the compatibility layer. */

export interface PluginIdentity {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly version?: string
  readonly source: PluginSource
}

/** A `shell` grant for these programs and no other. Each is a command name, looked up on the PATH, never a path. */
export interface PluginProgramGrant {
  readonly programs: readonly string[]
  /** The variables the plugin may set for them; none when absent. */
  readonly env?: readonly string[]
}

/**
 * What a plugin is allowed to do. Anything not declared is denied — a plugin
 * cannot widen its own reach at runtime.
 */
export interface PluginPermissions {
  readonly workspace: { readonly read: boolean; readonly write: boolean }
  /** Run programs, via `ctx.shell`: any, or only the ones named. */
  readonly shell: boolean | PluginProgramGrant
  readonly network: { readonly hosts: readonly string[] }
  readonly agents: { readonly invoke: boolean }
  /** `phone`: mark panels for the phone app, where the app draws them as cards (`phone-cards.ts`). Absent is false. */
  readonly ui: { readonly contribute: boolean; readonly phone?: boolean }
  /** Open and drive a visible browser on this machine, via `ctx.browser`. */
  readonly browser: boolean
  /** See and operate native Mac apps on this machine, via `ctx.computer`. */
  readonly computer: boolean
  /** Control the iOS Simulator on this machine, via `ctx.ios`. */
  readonly ios: boolean
  /** Control Android devices and emulators through adb, via `ctx.android`. */
  readonly android: boolean
  /**
   * Show a file, annotate it and edit it, via `ctx.editor`.
   *
   * Separate from `workspace.write` and not a substitute for it: this grants
   * the *surface* — putting a file in front of someone and marking it up.
   * Changing what is on disk still needs `workspace.write` as well, so a
   * plugin cannot reach a file through the editor that it could not have
   * written directly.
   */
  readonly editor: boolean
  /**
   * Work with the other conversations, via `ctx.team`: the shared board,
   * and messages routed to them by the host. The grant covers reaching the
   * surface; every routing guard — attribution, rate limits, inbound policy
   * — is the host's and applies regardless.
   */
  readonly team: boolean
  /**
   * Sign and record publications with `publish`, and execute host-owned writes with `write`.
   * `true` retains the original publish-only grant. Destinations and credentials belong to the host.
   */
  readonly forge: boolean | { readonly publish?: boolean; readonly write?: boolean }
  /**
   * The secrets the plugin may have the host sign requests with, each named
   * with its kind; a value is entered in the plugin's settings page and never
   * reaches the plugin unless its declaration carries the raw-read grant.
   * See `plugin-secrets.ts`.
   */
  readonly secrets: readonly import('./plugin-secrets.js').PluginSecretDeclaration[]
  /**
   * Show a screen of its own: the page its manifest's `app.entry` names, in a
   * sealed web view with its own origin, no network and no view of the desk.
   * The page reaches only its own plugin process, through `ctx.app`, and that
   * process reaches nothing beyond the grants above. Absent is false.
   */
  readonly app?: boolean
  /**
   * Commands of its own its page may ask to run, by name. The desk asks the
   * person about each, in the desk's own window, and runs it only on a yes.
   * Absent is none.
   */
  readonly appCommands?: readonly string[]
  /**
   * Keep data of its own on this computer, outside the project: its keyed
   * store for each project (`ctx.store`), and a running job's own folder
   * (`ctx.fs`, with the `files` proposal). Never another plugin's, and never
   * the checkout, which is `workspace`'s. Absent is false.
   */
  readonly storage?: boolean
  /**
   * Tools of other plugins it may use, each as `<plugin>/<tool>`, via
   * `ctx.plugins.call`. The tool has to be in the other plugin's `offers`,
   * and it runs with that plugin's grants, never this one's. Absent is none.
   */
  readonly calls?: readonly string[]
}

export const NO_PERMISSIONS: PluginPermissions = {
  workspace: { read: false, write: false },
  shell: false,
  network: { hosts: [] },
  agents: { invoke: false },
  ui: { contribute: false },
  browser: false,
  computer: false,
  ios: false,
  android: false,
  editor: false,
  team: false,
  forge: false,
  secrets: [],
  app: false,
}

export interface PluginInstance {
  readonly instanceId: PluginInstanceId
  readonly identity: PluginIdentity
  readonly state: PluginState
  readonly revision: number
  readonly permissions: PluginPermissions
  /** Service names this plugin injects, for rendering the dependency graph. */
  readonly injects: readonly string[]
  /** Service names this plugin provides. */
  readonly provides: readonly string[]
  readonly contributions: readonly CapabilityContribution[]
  readonly enabled: boolean
  /** Schema for the plugin's own configuration, rendered as a settings form. */
  readonly configSchema?: JsonSchema
  readonly config?: Readonly<Record<string, unknown>>
  /** The actions its manifest declares, as the host read them (`plugin-actions.ts`). */
  readonly actions?: readonly import('./plugin-actions.js').PluginAction[]
  /** The tools its manifest lets other plugins use (`plugin-calls.ts`). Absent is none. */
  readonly offers?: readonly string[]
  /**
   * The screen its manifest declares, for the sidebar's Apps group. Present
   * whether or not the screen was agreed to, so a refused plugin's row can
   * say why it did not start; the desk serves the page only under the grant.
   */
  readonly app?: PluginAppInfo
  /** What its install recorded, for a plugin installed from a folder, npm or git (`plugin-updates.ts`). */
  readonly installed?: PluginInstallRecord
  /**
   * The last time the host stopped its process for passing a limit — its
   * memory, or no longer answering — and the sentence that says so. Kept
   * after the restart that follows, until the plugin is turned off, updated
   * or removed.
   */
  readonly lastStop?: { readonly at: number; readonly cause: 'memory' | 'unresponsive'; readonly reason: string }
}

/** Why the desk stopped a plugin's process itself, rather than it quitting. */
export type PluginStopCause = 'would-not-stop' | 'memory' | 'unresponsive'

/** What the desk draws for a plugin's screen: the rest of the row is the desk's own. */
export interface PluginAppInfo {
  /** The manifest's icon as a `data:` image, drawn by the desk as a mask in its own ink; null when it has none. */
  readonly icon: string | null
  /**
   * Its process quit on its own and the desk has stopped starting it again:
   * when (ms since the epoch) and how. A first crash is restarted by itself;
   * a second within five minutes waits for the person. `cause` is
   * `would-not-stop` when it was stopped instead because calls from its page
   * went on past their stop, again and again; `memory` or `unresponsive` when
   * the host stopped it for a limit, and `reason` is then its sentence.
   */
  readonly stopped?: { readonly at: number; readonly code: number | null; readonly signal: string | null; readonly cause?: PluginStopCause; readonly reason?: string }
}

/**
 * What this desk offers plugins (`plugin/api`), as `harnessdesk plugin
 * inspect` lists it: the plugin API version a manifest's
 * `engines.harnessdesk` is held to, the members of `ctx` every plugin gets,
 * and each proposed API with whether a plugin that names it runs here.
 */
export interface PluginApiOffer {
  readonly apiVersion: string
  readonly services: readonly string[]
  readonly proposals: readonly {
    readonly name: string
    readonly description: string
    readonly allowed: boolean
  }[]
}

/**
 * One plugin, as `harnessdesk plugin inspect <id>` shows it
 * (`plugin/describe`): names and schemas only. It carries the names of the
 * secrets the plugin may read but never a value, and the schema of its
 * settings but never what is stored in them.
 */
export interface PluginDescription {
  readonly id: string
  readonly name: string
  readonly version: string | null
  readonly description: string | null
  readonly source: PluginSource
  readonly enabled: boolean
  readonly state: PluginState
  readonly permissions: PluginPermissions
  /** `permissions` as the sentences the install dialog shows. */
  readonly grants: readonly string[]
  readonly tools: readonly {
    readonly name: string
    readonly namespace: string
    readonly title: string | null
    readonly description: string
    readonly inputSchema: JsonSchema
    readonly requiresApproval: boolean
    readonly action: string | null
  }[]
  readonly jobs: readonly {
    readonly name: string
    readonly title: string
    readonly description: string | null
    readonly inputSchema: JsonSchema
  }[]
  readonly actions: readonly import('./plugin-actions.js').PluginAction[]
  readonly settingsSchema: JsonSchema | null
}

/**
 * Whether plugins that name proposed APIs may run here. A build run from
 * source always lets them (`packaged` false); a released build only while
 * the person's switch, `saved`, is on.
 */
export interface ProposedApiState {
  readonly packaged: boolean
  readonly saved: boolean
  readonly allowed: boolean
}

/**
 * The host preference that keeps the switch. Only `plugin/proposedApi/set`
 * writes it, because that is what starts and stops the plugins it decides.
 */
export const PROPOSED_API_PREFERENCE = 'allowProposedApi'

/**
 * Whether the command line may reload plugins here (`plugin/reload`): always
 * in a build run from source (`packaged` false), and in a released build only
 * while the person's switch, `saved`, is on.
 */
export interface PluginReloadState {
  readonly packaged: boolean
  readonly saved: boolean
  readonly allowed: boolean
}

/** The host preference that keeps that switch. Only `plugin/reload/allow` writes it. */
export const PLUGIN_RELOAD_PREFERENCE = 'allowPluginReload'

/**
 * What `plugin/reload` did with a save:
 * - `reloaded`: the new copy is in, and its process started;
 * - `failed`: the new copy is in, and its code did not start (`message` says why, as its page does);
 * - `review`: its manifest changed, so nothing was loaded, and the window asks the person;
 * - `refused`: nothing was loaded, for the reason `message` gives, and what ran runs on;
 * - `notInstalled`: no plugin on this desk was installed by path from that folder;
 * - `moved`: the folder changed after it was checked, so nothing was loaded; check it again.
 */
export type PluginReloadOutcome = 'reloaded' | 'failed' | 'review' | 'refused' | 'notInstalled' | 'moved'

export interface PluginReloadResult {
  readonly outcome: PluginReloadOutcome
  /** The plugin it reached, when it reached one. */
  readonly plugin: { readonly id: string; readonly name: string } | null
  /** One sentence for the person who saved. */
  readonly message: string
}

// -------------------------------------------------------------------- events

/** Kernel state changes, streamed to the UI the same way agent events are. */
export type ExtensionEvent =
  | { readonly type: 'plugin/added'; readonly plugin: PluginInstance }
  | { readonly type: 'plugin/updated'; readonly plugin: PluginInstance }
  | { readonly type: 'plugin/removed'; readonly instanceId: PluginInstanceId }
  | {
      /**
       * A whole revision of one plugin's contributions, replacing whatever it
       * had before. Emitted as a set rather than per-item so consumers swap
       * atomically.
       */
      readonly type: 'contributions/changed'
      readonly owner: PluginInstanceId
      readonly revision: number
      readonly contributions: readonly CapabilityContribution[]
    }
  | {
      readonly type: 'extension/log'
      readonly owner: PluginInstanceId
      readonly level: 'debug' | 'info' | 'warn' | 'error'
      readonly message: string
    }
  | {
      /**
       * A save reached the reload door, and the plugin's manifest is not the
       * one the person agreed to: nothing was loaded, and the window shows
       * the install dialog for `source`, the folder it was installed from.
       * `manifestDigest` is the manifest's now, so the same one is not asked
       * about twice. Only the host says this; a plugin's process cannot.
       */
      readonly type: 'plugin/review'
      readonly pluginId: string
      readonly name: string
      readonly source: string
      readonly manifestDigest: string
    }

// ------------------------------------------------------------------ invoking

export type ToolResult =
  | { readonly ok: true; readonly content: readonly ToolResultPart[] }
  | { readonly ok: false; readonly error: string }

export type ToolResultPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly url: string; readonly mimeType?: string }

/** Verdict from a `preToolUse` hook. */
export type HookVerdict =
  | { readonly decision: 'allow' }
  | { readonly decision: 'deny'; readonly reason: string }
  /** Ask the user, even though policy would otherwise have allowed it. */
  | { readonly decision: 'ask'; readonly reason: string }

/** A registry's verdict. Only the host registry supplies the asking registration. */
export interface HookAsk {
  readonly hook: HookContribution
  readonly reason: string
}
export type HookCheck = Exclude<HookVerdict, { decision: 'ask' }> |
  (Extract<HookVerdict, { decision: 'ask' }> & { readonly hook?: HookContribution; readonly asks?: readonly HookAsk[] })

export interface HookInvocation {
  readonly event: HookEvent
  readonly toolName?: string
  readonly arguments?: unknown
  readonly result?: ToolResult
  readonly scope: ScopeQuery
}

/**
 * The host-side view of everything plugins currently offer.
 *
 * Adapters read from it; the Cordis host writes to it. Nothing in this interface
 * mentions Cordis, so a second extension kernel could back it.
 */
export interface CapabilityRegistry {
  /** Contributions of one kind that apply in the given context. */
  list<K extends ContributionKind>(
    kind: K,
    query?: ScopeQuery,
  ): readonly Extract<CapabilityContribution, { kind: K }>[]

  plugins(): readonly PluginInstance[]

  invokeTool(id: ContributionId, args: unknown, scope: ScopeQuery): Promise<ToolResult>

  /** The runtime can report when this individual request ends, even while the turn continues. */
  invokeToolWithSignal?(id: ContributionId, args: unknown, scope: ScopeQuery, signal: AbortSignal): Promise<ToolResult>

  /** The caller's child turn has its own signal and uses the root's scope for host decisions. */
  invokeDelegatedTool?(id: ContributionId, args: unknown, scope: ScopeQuery, child: AbortSignal): Promise<ToolResult>

  /** This registry runs the hook chain as part of dispatch. */
  readonly handlesToolHooks?: true

  /** A deny ends the check. Otherwise the asking registrations are returned together. */
  runHooks(invocation: HookInvocation): Promise<HookCheck>

  /** Resolves context contributions into text to fold into a turn. */
  resolveContext(query: ScopeQuery): Promise<readonly { label: string; text: string }[]>

  subscribe(listener: (event: ExtensionEvent) => void): () => void
}
