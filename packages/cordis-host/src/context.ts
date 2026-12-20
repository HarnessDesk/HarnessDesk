import type { ComputerCapability } from '@harnessdesk/protocol'
import type { IosCapability } from './ios-types.js'
import type { AppCall, AppJson } from './app.js'
import type {
  CommandSpec,
  ContextSpec,
  HookSpec,
  ToolSpec,
  UiSpec,
} from './services.js'
import type { DecideFindingInput, EditorEdit, EditorEvent, EvidenceRecord, FindingReadInput, FindingSeatRow, FindingView, PersonNoticeInput, RaiseFindingInput, RepairFindingInput, ReviewCandidate, ReviewInput, ScopeQuery, UiDecoration,
  ForgeReference,
} from '@harnessdesk/protocol'

import type { Motion, MotionOptions, SmallPicture } from './browser-input.js'
import type { HttpRequestInit } from './capabilities.js'
import type {
  CdpEvent,
  ConsoleEntry,
  EmulateOptions,
  EmulateResult,
  NetworkEntry,
  PointerOptions,
  PointerTarget,
  ReadPageOptions,
  ScreenshotOptions,
  WaitOptions,
} from './browser.js'

/**
 * The context a HarnessDesk plugin receives.
 *
 * Declared structurally so plugin authors never import Cordis. A plugin is a
 * plain object with `apply(ctx)`, and this is what `ctx` offers — which is also
 * the whole API surface a plugin is allowed to reach.
 */
import type { ForgeIdentity, ForgeSeat } from './forge.js'
import type { ShellResult } from './capabilities.js'
import type { ProposedApis } from './proposals.js'

/**
 * `ProposedApis` adds the proposed APIs' members, each present only for a
 * plugin whose manifest names it in `proposedApi` (`proposals.ts`).
 */
export interface HarnessContext extends ProposedApis {
  /** See and operate native Mac apps. Requires the `computer` permission. */
  readonly computer: ComputerCapability
  /** Tools any agent can call. */
  readonly tools: { register(spec: ToolSpec): () => void }
  /** Observe or veto points in the agent's loop. */
  readonly hooks: { register(spec: HookSpec): () => void }
  /** Instructions and reference material folded into a turn. */
  readonly context: { register(spec: ContextSpec): () => void }
  /** Slash commands. */
  readonly commands: { register(spec: CommandSpec): () => void }
  /** Panels, rows, and settings sections. Requires the `ui` permission. */
  readonly ui: { register(spec: UiSpec): () => void }

  /** Filesystem access, confined to the open workspace by the permission gate. */
  readonly fs: {
    read(path: string): Promise<string>
    write(path: string, content: string): Promise<void>
    list(path?: string): Promise<{ name: string; directory: boolean }[]>
    exists(path: string): Promise<boolean>
  }
  /** Network access, limited to the hosts the manifest declares. */
  readonly http: {
    fetch(
      url: string,
      init?: HttpRequestInit,
    ): Promise<{ status: number; headers: Record<string, string>; body: string }>
    json<T = unknown>(url: string, init?: HttpRequestInit): Promise<T>
  }
  /**
   * Run a program. Requires the `shell` permission; arguments are never
   * shell-interpreted. During tools and context resolution, cwd defaults to
   * the calling conversation's checkout and is confined to it; otherwise it
   * defaults to the open workspace. Relative cwd is resolved against that root.
   * `exitCode` is -1 for a command with no exit of its own,
   * with `stderr` saying why: see `ShellResult` (review of #239, round 1).
   */
  readonly shell: {
    run(command: string, args?: readonly string[], options?: { cwd?: string; timeoutMs?: number }): Promise<ShellResult>
  }
  readonly pictures: import('./pictures.js').PictureEngine
  readonly servers: Pick<import('./servers.js').ServersService, 'manage'>
  readonly workspace: { readonly root: string | null; readonly branch: string | null }
  /**
   * A visible browser this plugin can drive, in the DevTools protocol.
   * Requires the `browser` permission.
   *
   * Coordinates in `click` and in a `{x, y}` pointer target are the
   * *screenshot's* pixels, so a model acts where it was shown to act. A
   * `ref_3` from `readPage` is resolved by the page and needs no such
   * correction.
   */
  /** Browser ownership comes from the live host invocation, never a plugin argument. */
  readonly browser: {
    /** `handedOff` when the setting sent the page to the default browser, which cannot be looked at. */
    open(url: string): Promise<{ url: string; title: string; handedOff?: true }>
    page(): Promise<{ url: string; title: string }>
    screenshot(options?: ScreenshotOptions): Promise<string>
    smallPicture(options?: ScreenshotOptions): Promise<SmallPicture>
    sequence<T>(run: () => Promise<T>): Promise<T>
    /**
     * The page as a PDF data URL, for a plugin that works with the bytes. A
     * tool result wants `savePdf`: a PDF returned as an image part is turned
     * into a sentence before any agent sees it (#51).
     */
    pdf(options?: { landscape?: boolean; printBackground?: boolean }): Promise<string>
    /**
     * The page as a PDF file on this machine, in a folder of its own: where
     * it was written, and its size. `name` names the file. The folder is
     * removed when the plugin that saved it stops: for a built-in, when the
     * desk quits.
     */
    savePdf(options?: { landscape?: boolean; printBackground?: boolean; name?: string }): Promise<{ path: string; bytes: number }>
    click(x: number, y: number, options?: PointerOptions): Promise<void>
    clickRef(ref: string, options?: PointerOptions): Promise<void>
    hover(target: PointerTarget): Promise<void>
    scroll(deltaX: number, deltaY: number, target?: PointerTarget): Promise<void>
    press(target: PointerTarget, options?: MotionOptions): Promise<Motion>
    drag(from: PointerTarget, to: PointerTarget, options?: MotionOptions): Promise<Motion>
    pinch(target: PointerTarget, options: MotionOptions & { scale: number }): Promise<Motion>
    key(key: string | readonly string[], count?: number, modifiers?: readonly string[], options?: MotionOptions): Promise<Motion>
    type(text: string, options?: { ref?: string; submit?: boolean }): Promise<void>
    fill(ref: string, value: string | boolean): Promise<unknown>
    upload(ref: string, files: readonly string[]): Promise<void>
    evaluate(expression: string): Promise<unknown>
    readPage(options?: ReadPageOptions): Promise<string>
    history(direction: 'back' | 'forward' | 'reload'): Promise<{ url: string; title: string }>
    waitFor(options?: WaitOptions): Promise<boolean>
    emulate(options?: EmulateOptions): Promise<EmulateResult>
    console(options?: {
      capturedOnly?: boolean
      limit?: number
      onlyErrors?: boolean
      pattern?: string
    }): Promise<readonly ConsoleEntry[]>
    network(options?: {
      limit?: number
      urlPattern?: string
      requestId?: string
    }): Promise<readonly NetworkEntry[] | { body: string; base64: boolean }>
    /** Any DevTools method at all — the ceiling this service does not impose. */
    cdp(method: string, params?: Record<string, unknown>): Promise<unknown>
    events(options?: { method?: string; limit?: number }): Promise<readonly CdpEvent[]>
    /**
     * Gives the browser to the person — a sign-in, a CAPTCHA, a code, a
     * payment — and waits until they hand it back: what the agent is told
     * then. Rejects when they cancel, or the turn ends first. An agent's call
     * only.
     */
    handoff(reason: string): Promise<string>
    signIn(username?: string): Promise<{ site: string; username: string; filled: readonly string[] }>
    close(): Promise<void>
  }
  /**
   * The file the person is looking at, driven as data. Requires the `editor`
   * permission — and `applyEdits` requires `workspace.write` on top, so the
   * editor never becomes a second road to the disk.
   *
   * There is deliberately no way to read a file's text through this service.
   * A plugin that wants content reads it with `ctx.fs`, under the gate that
   * governs every other read it makes.
   */
  /**
   * The plugin's side of its own screen. Requires the `app` permission and
   * an `app` in the manifest. The page calls a method by name and gets the
   * handler's answer; `post` sends an event to every open page. JSON only,
   * both ways, and no authority of its own: a handler acts with this
   * plugin's grants. A call past its deadline aborts the handler's
   * `call.signal`; the process runs on. See `app.ts`.
   */
  readonly app: {
    onMessage(method: string, handler: (params: AppJson, call: AppCall) => unknown): () => void
    post(name: string, data?: unknown): Promise<number>
  }
  readonly editor: {
    open(path: string): Promise<void>
    decorate(path: string, decorations: readonly UiDecoration[]): Promise<void>
    clearDecorations(path: string): Promise<void>
    applyEdits(path: string, edits: readonly EditorEdit[]): Promise<{ hash: string }>
    close(path: string): Promise<void>
    events(): Promise<readonly EditorEvent[]>
  }
  /**
   * The shared board and messages to the other conversations, routed by the
   * host. Requires the `team` permission.
   *
   * Every verb takes the `ScopeQuery` its tool invocation carried: which
   * conversation is asking is the substance here — a claim needs an owner,
   * a message needs a sender — and the host refuses unscoped writes rather
   * than guessing. Results are prose composed host-side for the calling
   * model; expected outcomes (a claim someone else holds, a path conflict)
   * are sentences, not throws.
   */
  /**
   * What the desk adds around a git forge a plugin reaches with its own
   * `gh`: the seat of the calling conversation, for a signature, and the
   * record of what was published, drawn in the transcript. Requires the
   * `forge` permission. Every verb takes the `ScopeQuery` its tool
   * invocation carried, for the reason the team verbs do.
   */
  readonly forge: Pick<import('./forge.js').ForgeService, 'repository' | 'associatedPullRequest' | 'push' | 'pullRequest' | 'review' | 'comment' | 'record' | 'attribute' | 'reviewThreads' | 'settleThread'> & {
    seat(scope?: ScopeQuery): Promise<ForgeSeat | null>
    identity(scope?: ScopeQuery): Promise<ForgeIdentity>
    publish(reference: ForgeReference, scope?: ScopeQuery): Promise<void>
    /** Whether this invocation's conversation may put words on the forge now: asked before every forge mutation. */
    publicationAllowed(scope?: ScopeQuery): Promise<{ ok: true } | { ok: false; reason: string }>
  }
  /**
   * One read-only question to another agent, answered once. Requires
   * `agents.invoke`. The host decides whether the calling conversation may
   * ask, whom and how often, from the `ScopeQuery` its tool invocation
   * carried; the answer's text is the other agent's, and untrusted.
   */
  readonly agents: {
    ask(input: import('./agents.js').AskInput, scope?: ScopeQuery): Promise<import('./agents.js').AskAnswer>
  }
  readonly team: {
    board(scope?: ScopeQuery): Promise<string>
    addIntent(
      args: {
        readonly title: string
        readonly detail?: string
        readonly files?: readonly string[]
        readonly dependsOn?: readonly number[]
      },
      scope?: ScopeQuery,
    ): Promise<string>
    /** `files` are the paths this claim will touch, added to the intent's own. */
    claim(intent: number, scope?: ScopeQuery, files?: readonly string[]): Promise<string>
    /** The next open, unblocked, unconflicted card, whichever it is, taken atomically. */
    claimNext(scope?: ScopeQuery, files?: readonly string[]): Promise<string>
    /**
     * Blocks until this conversation's board has a card it can take. What
     * lets a seat live inside one turn: it costs one tool call and no tokens
     * between calls, because the board wakes it rather than it polling.
     */
    awaitWork(
      options: { readonly blockMs?: number; readonly cycle?: number },
      scope?: ScopeQuery,
    ): Promise<string>
    /** Wait for one member's currently running turn without sending or polling. */
    awaitMember(
      options: { readonly member: string; readonly cycle?: number; readonly blockMs?: number },
      scope?: ScopeQuery,
    ): Promise<string>
    conflicts(paths: readonly string[], scope?: ScopeQuery): Promise<string>
    complete(
      intent: number,
      args: {
        readonly note?: string
        readonly handoff?: string
        /**
         * The one word a rule branches on. Free-form at this seam; a card
         * belonging to a flow is held to the outcomes its role declared.
         */
        readonly outcome?: string
        /** One list of path patterns per card of a later round, in card order. */
        readonly split?: readonly (readonly string[])[]
      },
      scope?: ScopeQuery,
    ): Promise<string>
    /**
     * The host commits the caller's card's own work — what changed since it
     * was claimed — in its checkout, with `message`, so an agent never needs
     * write access to `.git` to commit (#1074). Answers the commit, or why not.
     */
    commitWork(intent: number, message: string, scope?: ScopeQuery): Promise<string>
    /**
     * The host runs one of the caller's card's flow's declared checks, by
     * name, on the commit the card was handed, in a checkout of its own
     * (#1082). Only a Seat that cannot write. Answers pass or fail with the
     * last of its output, or why not.
     */
    runCheck(intent: number, args: { readonly name?: string; readonly commit?: string }, scope?: ScopeQuery): Promise<string>
    release(
      intent: number,
      args: { readonly reason?: string; readonly blocked?: boolean; readonly forPerson?: boolean },
      scope?: ScopeQuery,
    ): Promise<string>
    handoff(intent: number, scope?: ScopeQuery): Promise<string>
    status(scope?: ScopeQuery): Promise<string>
    send(
      args: { readonly to: string; readonly text: string; readonly wake?: boolean },
      scope?: ScopeQuery,
    ): Promise<string>
    /**
     * Observed predecessor subjects this conversation's own claimed card may
     * judge — structured, never prose; empty when it holds no such card.
     */
    reviewCandidates(intent: number, scope?: ScopeQuery): Promise<readonly ReviewCandidate[]>
    /**
     * Tells the person something, from the calling conversation's Agent: kept
     * in the inbox, or on that conversation's composer. The person's setting
     * decides where it lands and whether it lands at all.
     */
    notify(input: PersonNoticeInput, scope?: ScopeQuery): Promise<string>
    /**
     * Records one structured verdict against an observed candidate. Throws
     * the refusal rather than returning a sentence; the caller words it.
     */
    recordReview(input: ReviewInput, scope?: ScopeQuery): Promise<EvidenceRecord>
    /** Raises a finding against a candidate this card was offered. Throws the refusal. */
    raiseFinding(input: RaiseFindingInput, scope?: ScopeQuery): Promise<FindingView>
    /** Claims a finding repaired at this Seat's committed head. Throws the refusal. */
    repairFinding(input: RepairFindingInput, scope?: ScopeQuery): Promise<FindingView>
    /** The raising Agent's verdict on its own finding, from a later review. Throws the refusal. */
    decideFinding(input: DecideFindingInput, scope?: ScopeQuery): Promise<FindingView>
    /** This Goal's findings, bounded, for the card this Seat holds. */
    listFindings(input: FindingReadInput, scope?: ScopeQuery): Promise<readonly FindingSeatRow[]>
  }
  /** The iOS Simulator, via simctl. Requires the `ios` permission. */
  readonly ios: IosCapability & Pick<import('./ios.js').IosService, 'appLog' | 'crashReports' | 'build' | 'reserveSize'>

  /**
   * Android devices and emulators, via adb. Requires the `android` permission.
   * Every call that touches a device takes an optional `serial` — one of the
   * serials `devices()` lists. Without it adb picks the device, which it can
   * only do when exactly one is attached; with two, the call is refused with
   * the serials to choose from.
   */
  readonly android: Pick<import('./android.js').AndroidDevices, import('./android.js').AndroidMethod>
  readonly harness: {
    readonly instanceId: string
    readonly workspaceRoot: string | null
    log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
  }

  /** Cordis lifecycle, available for plugins that need tracked cleanup directly. */
  effect(execute: () => () => void, label?: string): () => void
  on(event: string, listener: (...args: never[]) => void): () => void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  plugin(plugin: any, config?: unknown): unknown
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  provide(name: string, value?: any): () => void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(name: string): any
}

/** A plugin definition, in the shape Cordis accepts. */
export interface HarnessPluginModule<Config = Record<string, unknown>> {
  readonly name: string
  /** Service names this plugin needs before it will start. */
  readonly inject?: readonly string[]
  readonly provide?: string | readonly string[]
  apply(ctx: HarnessContext, config: Config): void | Promise<void>
}
