/**
 * The HarnessDesk plugin API, version 1.14.0: what `ctx` offers (`HarnessContext`),
 * the plugin definition (`HarnessPluginModule`, `HarnessPlugin`) and `harnessdesk.plugin.json`
 * (`PluginManifestFile`).
 *
 * Written by `pnpm plugin-api` from `packages/cordis-host/plugin-api.md`; do not edit it by hand.
 * Types only: nothing here runs. `AbortSignal` is the one name it takes from the
 * environment, so compile with Node's types (`@types/node`) or the DOM library.
 */

// The brand that keeps one kind of id from passing for another. Ids come from the host.
declare const brand: unique symbol

/** The plugin API version these declarations describe; `engines.harnessdesk` in a manifest names a range of it. */
export type PluginApiVersion = '1.14.0'

export type AndroidAction = { center: PixelPoint; durationMs: number; endDistance: number; frameId?: string; kind: "pinch"; startDistance: number } | { durationMs: number; frameId?: string; from: PixelPoint; kind: "swipe"; to: PixelPoint } | { durationMs: number; frameId?: string; kind: "longPress"; x: number; y: number } | { frameId?: string; kind: "drag"; path: readonly TimedPoint[] } | { kind: "rotateDevice"; orientation: IosOrientation }

export interface AndroidDevice {
  readonly description: string
  readonly serial: string
  readonly state: string
}

export interface AskAnswer {
  readonly agentName: string
  readonly text: string
  readonly truncated: boolean
}

export interface AskInput {
  readonly agent: string
  readonly context: null | string
  readonly question: string
}

export interface BuildQuery {
  destination?: string
  scheme: string
}

export type CapabilityScope = { readonly kind: "agent"; readonly runtime: RuntimeId } | { readonly kind: "global" } | { readonly kind: "session"; readonly sessionId: SessionId } | { readonly kind: "turn"; readonly sessionId: SessionId; readonly turnId: TurnId } | { readonly kind: "workspace"; readonly root: string }

export interface CardRef {
  readonly board: string
  readonly id: number
}

export interface CdpEvent {
  readonly method: string
  readonly params: Record<string, unknown>
}

export interface CheckRun {
  readonly name: string
  readonly state: "cancelled" | "failed" | "passed" | "pending" | "skipped"
  readonly url: null | string
}

export type CommandHandler = (argument: string, scope: ScopeQuery) => Promise<void> | void

export interface CommandSpec {
  readonly action?: string
  readonly argumentHint?: string
  readonly description: string
  readonly name: string
  run: CommandHandler
  readonly scope?: CapabilityScope
}

export interface Comparison {
  labels: string[]
  markChanges?: boolean
  pictures: string[]
  saveAs?: string
}

export type ComputerAction = { readonly button?: "left" | "right"; readonly count?: number; readonly kind: "click"; readonly modifiers?: readonly ComputerModifier[]; readonly ref?: string; readonly x?: number; readonly y?: number } | { readonly count?: number; readonly key: string; readonly kind: "key"; readonly modifiers?: readonly ComputerModifier[] } | { readonly deltaX: number; readonly deltaY: number; readonly kind: "scroll"; readonly x?: number; readonly y?: number } | { readonly from: ComputerPoint; readonly kind: "drag"; readonly to: ComputerPoint } | { readonly kind: "type"; readonly ref?: string; readonly text: string }

export interface ComputerApp {
  readonly bundleId: string
  readonly frontmost: boolean
  readonly name: string
  readonly pid: null | number
}

export interface ComputerCapability {
  apps: () => Promise<readonly ComputerApp[]>
  interact: (app: string, action: ComputerAction) => Promise<ComputerFrame>
  open: (app: string) => Promise<ComputerFrame>
  read: (app: string, query?: string) => Promise<{ outline: string }>
  screenshot: (app?: string) => Promise<ComputerFrame>
}

export interface ComputerFrame {
  readonly app: string
  readonly height: number
  readonly scale: number
  readonly url: string
  readonly width: number
}

export type ComputerModifier = "command" | "control" | "option" | "shift"

export interface ComputerPoint {
  readonly x: number
  readonly y: number
}

export interface ConsentDetail {
  readonly full?: string
  readonly key: string
  readonly label: string
  readonly value: string
}

export interface ConsoleEntry {
  readonly level: string
  readonly line?: number
  readonly text: string
  readonly url?: string
}

export interface ContextChip {
  readonly description?: string
  readonly icon?: ContextChipIcon
  readonly match?: string
  readonly prompt?: string
  readonly requiresTeam?: boolean
  readonly suggests?: boolean
}

export type ContextChipIcon = "check" | "diff" | "image" | "issue" | "team" | "terminal"

export interface ContextImage {
  readonly dataUrl: string
  readonly name?: string
}

export type ContextResolution = string | { readonly image?: ContextImage; readonly text?: string }

export type ContextResolver = (scope: ScopeQuery, ref?: string) => ContextResolution | Promise<ContextResolution>

export interface ContextSpec {
  readonly chip?: ContextChip
  readonly form?: "instructions" | "resource"
  readonly label: string
  readonly mimeType?: string
  resolve: ContextResolver
  readonly scope?: CapabilityScope
  suggest?: ContextSuggester
}

export type ContextSuggester = (scope: ScopeQuery, query: string) => Promise<readonly ContextSuggestion[]> | readonly ContextSuggestion[]

export interface ContextSuggestion {
  readonly detail?: string
  readonly ref: string
  readonly state?: string
  readonly title: string
}

export interface DecideFindingInput {
  readonly candidate: string
  readonly expected: number
  readonly finding: string
  readonly intent: number
  readonly note: string
  readonly request: string
  readonly state: "open" | "repaired" | "withdrawn"
}

export type DeviceSize = "foldable" | "large" | "small" | "tablet"

export interface EditorEdit {
  readonly fromLine: number
  readonly text: string
  readonly toLine?: number
}

export type EditorEvent = { readonly at: number; readonly hash: string; readonly kind: "saved"; readonly path: string } | { readonly at: number; readonly kind: "changed"; readonly path: string } | { readonly at: number; readonly kind: "closed"; readonly path: string } | { readonly at: number; readonly kind: "opened"; readonly path: string }

export interface EmulateOptions {
  readonly colorScheme?: "dark" | "light"
  readonly deviceScaleFactor?: number
  readonly height?: number
  readonly mobile?: boolean
  readonly offline?: boolean
  readonly reset?: boolean
  readonly screenshot?: "small" | boolean
  readonly touch?: boolean
  readonly userAgent?: string
  readonly width?: number
}

export interface EmulateResult {
  readonly factor?: number
  readonly height: number
  readonly scale?: number
  readonly screenshot?: string
  readonly width: number
}

export type Evidence = { readonly added: number; readonly commits?: readonly string[]; readonly dirty?: boolean; readonly files: number; readonly from: string; readonly kind: "diff"; readonly removed: number; readonly to: string } | { readonly advisory?: true; readonly at: string; readonly counted?: boolean; readonly digest?: string; readonly dirty: boolean; readonly exit: null | number; readonly kind: "check"; readonly name: string; readonly run: string; readonly tail: string; readonly timedOut: boolean } | { readonly against?: readonly string[]; readonly at: string; readonly by: string; readonly kind: "review"; readonly reviewTarget?: ReviewTargetBinding; readonly verdict: string } | { readonly at: string; readonly checks: readonly CheckRun[]; readonly kind: "ci" } | { readonly at: string; readonly id: string; readonly kind: "finding"; readonly state: "open" | "repaired" | "withdrawn" } | { readonly exact: boolean; readonly kind: "spend"; readonly turns: number; readonly usd: number } | { readonly head: string; readonly kind: "pr"; readonly number: number; readonly state: "closed" | "merged" | "open"; readonly url: null | string }

export interface EvidenceCheckout {
  readonly branch: null | string
  readonly cwd: string
}

export interface EvidenceRecord {
  readonly card?: CardRef | null
  readonly checkout?: EvidenceCheckout | null
  readonly fact: Evidence
  readonly finding?: FindingDetail | null
  readonly id: string
  readonly intake?: IntakeObservation | null
  readonly observedAt: number
  readonly posted?: null | { readonly comment: number; readonly pr: number }
  readonly restored?: Restored | null
  readonly round?: null | number
  readonly seat?: null | string
}

export interface FindingAnchor {
  readonly line: number
  readonly path: string
  readonly side: "LEFT" | "RIGHT"
}

export type FindingCategory = "ordinary" | "regression" | "security"

export interface FindingDetail {
  readonly event: FindingEvent
  readonly operation: string
  readonly origin: FindingOrigin
  readonly sequence: number
  readonly version: 1
}

export type FindingEvent = { readonly anchor: FindingAnchor | null; readonly blocking: boolean; readonly body: string; readonly category: FindingCategory; readonly kind: "raise"; readonly related: null | string; readonly title: string } | { readonly by: "person" | "seat"; readonly kind: "verdict"; readonly note: string; readonly state: "open" | "repaired" | "withdrawn" } | { readonly from: string; readonly kind: "carry"; readonly receipt: string; readonly to: string } | { readonly kind: "post"; readonly location: FindingPost } | { readonly kind: "repair"; readonly note: string }

export interface FindingOrigin {
  readonly at: string
  readonly card: number
  readonly goal: string
  readonly round: number
  readonly run: string
  readonly seat: string
}

export interface FindingPost {
  readonly comment: number
  readonly kind: "issue-comment" | "review-comment"
  readonly operation: string
  readonly pr: number
  readonly repo: string
  readonly url: string
}

export interface FindingReadInput {
  readonly filter?: "all" | "blocking" | "open"
  readonly intent: number
}

export interface FindingSeatRow {
  readonly activeBlocking?: boolean
  readonly anchor: FindingAnchor | null
  readonly blocking: boolean
  readonly body: string
  readonly category: FindingCategory
  readonly decidableNow: boolean
  readonly evidence: readonly string[]
  readonly id: string
  readonly inactiveReason?: string
  readonly lifecycle: FindingState
  readonly origin: FindingOrigin
  readonly ownerGoal: string
  readonly personDecides?: true
  readonly posted: readonly FindingPost[]
  readonly problem: null | string
  readonly raisedByYou: boolean
  readonly related: null | string
  readonly restored: boolean
  readonly sequence: number
  readonly title: string
}

export interface FindingState {
  readonly confirmed: boolean
  readonly repairs: readonly string[]
  readonly state: "open" | "repaired" | "withdrawn"
}

export interface FindingView {
  readonly activeBlocking?: boolean
  readonly anchor: FindingAnchor | null
  readonly blocking: boolean
  readonly body: string
  readonly category: FindingCategory
  readonly evidence: readonly string[]
  readonly id: string
  readonly inactiveReason?: string
  readonly lifecycle: FindingState
  readonly origin: FindingOrigin
  readonly ownerGoal: string
  readonly posted: readonly FindingPost[]
  readonly problem: null | string
  readonly related: null | string
  readonly restored: boolean
  readonly sequence: number
  readonly title: string
}

export interface FlowLanded {
  readonly apart?: true
  readonly at: string
  readonly branch: string
  readonly inPlace?: true
  readonly since: string
  readonly whole?: true
}

export type ForgeAssociatedPullRequest = { readonly number: number; readonly repository: string; readonly status: "found" } | { readonly status: "ambiguous" } | { readonly status: "none" } | { readonly status: "unavailable" }

export interface ForgeAttribute {
  readonly branch: string
  readonly sha: string
}

export interface ForgeComment {
  readonly body: string
  readonly number: number
  readonly subject: "issue" | "pullRequest"
}

export interface ForgeCreate {
  readonly base?: string
  readonly body: string
  readonly draft?: boolean
  readonly head: string
  readonly title: string
}

export interface ForgeGitEntry {
  readonly approval: null | { readonly at?: number; readonly by: "ceiling" | "person" | "standing" | "steered" }
  readonly at: number
  readonly branch?: string
  readonly id: string
  readonly lease?: null | string
  readonly number?: number
  readonly op: "issue.comment" | "observed" | "pr.comment" | "pr.create" | "pr.merge" | "pr.review" | "pr.thread.answer" | "pr.thread.resolve" | "pr.update" | "push"
  readonly outcome: "failed" | "intent" | "observed-merged" | "ok" | "refused" | "rejected" | "unknown"
  readonly previousSha?: null | string
  readonly reason?: string
  readonly repository: string
  readonly requester: ForgeRequester | { readonly kind: "outside" }
  readonly sha?: string
  readonly thread?: string
}

export interface ForgeIdentity {
  readonly available: boolean
  readonly login: null | string
  readonly reason: null | string
  readonly via: "app" | "gh"
}

export interface ForgeMerge {
  readonly body?: string
  readonly head: string
  readonly method: "merge" | "rebase" | "squash"
  readonly number: number
}

export interface ForgePush {
  readonly branch: string
  readonly expect: "create" | { readonly head: string }
  readonly sha: string
}

export interface ForgeRecordQuery {
  readonly branch?: string
  readonly limit?: number
  readonly number?: number
}

export type ForgeReference = ForgeReferenceFields & { readonly commits?: number; readonly kind: "branch"; readonly number?: number; readonly previousSha: null | string; readonly ref: string; readonly sha: string } | ForgeReferenceFields & { readonly kind: "comment" | "issue" | "pullRequest" | "review"; readonly number: number; readonly previousSha?: undefined; readonly ref?: undefined; readonly sha?: undefined }

export interface ForgeReferenceFields {
  readonly action?: "merged" | "opened" | "posted" | "updated"
  readonly additions: null | number
  readonly author: null | string
  readonly deletions: null | number
  readonly excerpt: null | string
  readonly files: null | number
  readonly kind: "branch" | "comment" | "issue" | "pullRequest" | "review"
  readonly repo: string
  readonly signature: null | string
  readonly state: "closed" | "draft" | "merged" | "open" | null
  readonly subject?: "issue" | "pullRequest"
  readonly title: null | string
  readonly url: string
  readonly via: "app" | "gh"
}

export interface ForgeRequester {
  readonly conversation?: null | { readonly runtime: string; readonly sessionId: string; readonly title?: string }
  readonly id: string
  readonly kind: "lead-goal" | "person" | "session"
  readonly seat?: null | { readonly label: string; readonly role: null | string; readonly round: null | number; readonly team: null | string }
}

export interface ForgeReview {
  readonly body: string
  readonly event: "approve" | "comment" | "request-changes"
  readonly number: number
}

export interface ForgeReviewThread {
  readonly answered: boolean
  readonly author: null | string
  readonly body: string
  readonly bot: boolean
  readonly id: string
  readonly line: null | number
  readonly path: null | string
  readonly resolved: boolean
}

export interface ForgeReviewThreads {
  readonly number: number
  readonly repository: string
  readonly state: "closed" | "merged" | "open" | null
  readonly threads: readonly ForgeReviewThread[]
  readonly title: null | string
  readonly truncated?: boolean
  readonly url: string
}

export interface ForgeSeat {
  readonly agent: string
  readonly effort: null | string
  readonly label: string
  readonly model: null | string
  readonly role: null | string
  readonly round: null | number
  readonly team: null | string
  readonly thinking: boolean
  readonly version: null | string
}

export interface ForgeThreadSettle {
  readonly answer?: string
  readonly number: number
  readonly outcome: "declined" | "fixed"
  readonly thread: string
}

export interface ForgeThreadSettled {
  readonly outcome: "already-resolved" | "answered" | "resolved"
  readonly output: string
  readonly pullRequest: {
    readonly state: "closed" | "merged" | "open" | null
    readonly title: null | string
    readonly url: string
  }
  readonly repository: string
  readonly url: null | string
}

export interface ForgeThreadsQuery {
  readonly number: number
}

export interface ForgeUpdate {
  readonly base?: string
  readonly body?: string
  readonly number: number
  readonly title?: string
}

export interface ForgeWriteResult {
  readonly output: string
  readonly repository: string
}

export interface HarnessContext extends ProposedApis {
  readonly agents: {
    ask: (input: AskInput, scope?: ScopeQuery) => Promise<AskAnswer>
  }
  readonly android: {
    devices: () => Promise<readonly AndroidDevice[]>
    frame: (serial?: string) => Promise<{ frameId: string; height: number; url: string; width: number }>
    getAppearance: (serial?: string) => Promise<string>
    getFontScale: (serial?: string) => Promise<number>
    install: (apkPath: string, serial?: string) => Promise<void>
    interact: (action: AndroidAction, serial?: string) => Promise<{ frameId: string; height: number; url: string; width: number }>
    key: (key: string, serial?: string) => Promise<void>
    launch: (target: string, serial?: string) => Promise<void>
    logcat: (lines?: number, tag?: string, serial?: string) => Promise<string>
    openUrl: (url: string, serial?: string) => Promise<void>
    screenshot: (serial?: string) => Promise<string>
    setAppearance: (value: "dark" | "light", serial?: string) => Promise<string>
    setFontScale: (scale: number, serial?: string) => Promise<number>
    tap: (x: number, y: number, serial?: string) => Promise<void>
    terminate: (bundleId: string, serial?: string) => Promise<void>
    text: (text: string, serial?: string) => Promise<void>
  }
  readonly browser: {
    cdp: (method: string, params?: Record<string, unknown>) => Promise<unknown>
    click: (x: number, y: number, options?: PointerOptions) => Promise<void>
    clickRef: (ref: string, options?: PointerOptions) => Promise<void>
    close: () => Promise<void>
    console: (options?: { capturedOnly?: boolean; limit?: number; onlyErrors?: boolean; pattern?: string }) => Promise<readonly ConsoleEntry[]>
    drag: (from: PointerTarget, to: PointerTarget, options?: MotionOptions) => Promise<Motion>
    emulate: (options?: EmulateOptions) => Promise<EmulateResult>
    evaluate: (expression: string) => Promise<unknown>
    events: (options?: { limit?: number; method?: string }) => Promise<readonly CdpEvent[]>
    fill: (ref: string, value: boolean | string) => Promise<unknown>
    handoff: (reason: string) => Promise<string>
    history: (direction: "back" | "forward" | "reload") => Promise<{ title: string; url: string }>
    hover: (target: PointerTarget) => Promise<void>
    key: (key: readonly string[] | string, count?: number, modifiers?: readonly string[], options?: MotionOptions) => Promise<Motion>
    network: (options?: { limit?: number; requestId?: string; urlPattern?: string }) => Promise<readonly NetworkEntry[] | { base64: boolean; body: string }>
    open: (url: string) => Promise<{ handedOff?: true; title: string; url: string }>
    page: () => Promise<{ title: string; url: string }>
    pdf: (options?: { landscape?: boolean; printBackground?: boolean }) => Promise<string>
    pinch: (target: PointerTarget, options: MotionOptions & { scale: number }) => Promise<Motion>
    press: (target: PointerTarget, options?: MotionOptions) => Promise<Motion>
    readPage: (options?: ReadPageOptions) => Promise<string>
    savePdf: (options?: { landscape?: boolean; name?: string; printBackground?: boolean }) => Promise<{ bytes: number; path: string }>
    screenshot: (options?: ScreenshotOptions) => Promise<string>
    scroll: (deltaX: number, deltaY: number, target?: PointerTarget) => Promise<void>
    sequence: <T>(run: () => Promise<T>) => Promise<T>
    signIn: (username?: string) => Promise<{ filled: readonly string[]; site: string; username: string }>
    smallPicture: (options?: ScreenshotOptions) => Promise<SmallPicture>
    type: (text: string, options?: { ref?: string; submit?: boolean }) => Promise<void>
    upload: (ref: string, files: readonly string[]) => Promise<void>
    waitFor: (options?: WaitOptions) => Promise<boolean>
  }
  readonly commands: {
    register: (spec: CommandSpec) => () => void
  }
  readonly computer: ComputerCapability
  readonly context: {
    register: (spec: ContextSpec) => () => void
  }
  readonly editor: {
    applyEdits: (path: string, edits: readonly EditorEdit[]) => Promise<{ hash: string }>
    clearDecorations: (path: string) => Promise<void>
    close: (path: string) => Promise<void>
    decorate: (path: string, decorations: readonly UiDecoration[]) => Promise<void>
    events: () => Promise<readonly EditorEvent[]>
    open: (path: string) => Promise<void>
  }
  effect: (execute: () => () => void, label?: string) => () => void
  readonly forge: {
    associatedPullRequest: (scope?: ScopeQuery) => Promise<ForgeAssociatedPullRequest>
    attribute: (args: ForgeAttribute, scope?: ScopeQuery) => Promise<"outside" | ForgeRequester>
    comment: (args: ForgeComment, scope?: ScopeQuery) => Promise<ForgeWriteResult>
    identity: (scope?: ScopeQuery) => Promise<ForgeIdentity>
    publicationAllowed: (scope?: ScopeQuery) => Promise<{ ok: false; reason: string } | { ok: true }>
    publish: (reference: ForgeReference, scope?: ScopeQuery) => Promise<void>
    readonly pullRequest: {
      create: (args: ForgeCreate, scope?: ScopeQuery) => Promise<ForgeWriteResult>
      merge: (args: ForgeMerge, scope?: ScopeQuery) => Promise<ForgeWriteResult>
      update: (args: ForgeUpdate, scope?: ScopeQuery) => Promise<ForgeWriteResult>
    }
    push: (args: ForgePush, scope?: ScopeQuery) => Promise<ForgeWriteResult>
    record: (args: ForgeRecordQuery, scope?: ScopeQuery) => Promise<readonly ForgeGitEntry[]>
    repository: (scope?: ScopeQuery) => Promise<null | string>
    review: (args: ForgeReview, scope?: ScopeQuery) => Promise<ForgeWriteResult>
    reviewThreads: (args: ForgeThreadsQuery, scope?: ScopeQuery) => Promise<ForgeReviewThreads>
    seat: (scope?: ScopeQuery) => Promise<ForgeSeat | null>
    settleThread: (args: ForgeThreadSettle, scope?: ScopeQuery) => Promise<ForgeThreadSettled>
  }
  readonly fs: {
    exists: (path: string) => Promise<boolean>
    list: (path?: string) => Promise<{ directory: boolean; name: string }[]>
    read: (path: string) => Promise<string>
    write: (path: string, content: Uint8Array<ArrayBufferLike> | string, options?: { readonly folders?: boolean }) => Promise<void>
  }
  get: (name: string) => any
  readonly harness: {
    readonly instanceId: string
    log: (level: "debug" | "error" | "info" | "warn", message: string) => void
    readonly workspaceRoot: null | string
  }
  readonly hooks: {
    register: (spec: HookSpec) => () => void
  }
  readonly http: {
    fetch: (url: string, init?: HttpRequestInit) => Promise<{ body: string; headers: Record<string, string>; status: number }>
    json: <T = unknown>(url: string, init?: HttpRequestInit) => Promise<T>
  }
  readonly ios: {
    appLog: (...args: [LogQuery, (string | undefined)?]) => Promise<string>
    boot: (udid: string, options?: { openWindow?: boolean }) => Promise<void>
    booted: (udid?: string) => Promise<SimDevice>
    build: (...args: [BuildQuery, (string | undefined)?]) => Promise<{ app: null | string; diagnostics: string[]; result: string }>
    crashReports: (...args: [string, (string | undefined)?, (string | undefined)?]) => Promise<string | { date: string; exception: string | undefined; frames: string[] | undefined; id: string; thread: string | undefined } | { date: string; exception: string; frames: string[]; id: string; thread: number | undefined }[]>
    devices: () => Promise<readonly SimDevice[]>
    diagnose: () => Promise<IosSetup>
    frame: (udid?: string) => Promise<IosFrame>
    getAppearance: (udid?: string) => Promise<IosAppearance>
    install: (path: string, udid?: string) => Promise<void>
    interact: (action: IosAction, udid?: string) => Promise<IosFrame>
    launch: (bundleId: string, udid?: string) => Promise<void>
    openUrl: (url: string, udid?: string) => Promise<void>
    reserveSize: (...args: [DeviceSize]) => Promise<SimDevice>
    screenshot: (udid?: string) => Promise<string>
    setAppearance: (value: "dark" | "light", udid?: string) => Promise<IosAppearance>
    tap: (x: number, y: number, udid?: string) => Promise<void>
    terminate: (bundleId: string, udid?: string) => Promise<void>
  }
  on: (event: string, listener: (...args: never[]) => void) => () => void
  readonly pictures: PictureEngine
  plugin: (plugin: any, config?: unknown) => unknown
  provide: (name: string, value?: any) => () => void
  readonly servers: {
    manage: (request: ServerRequest, scope: ScopeQuery) => Promise<unknown>
  }
  readonly shell: {
    run: (command: string, args?: readonly string[], options?: { cwd?: string; timeoutMs?: number }) => Promise<ShellResult>
  }
  readonly team: {
    addIntent: (args: { readonly dependsOn?: readonly number[]; readonly detail?: string; readonly files?: readonly string[]; readonly title: string }, scope?: ScopeQuery) => Promise<string>
    awaitMember: (options: { readonly blockMs?: number; readonly cycle?: number; readonly member: string }, scope?: ScopeQuery) => Promise<string>
    awaitWork: (options: { readonly blockMs?: number; readonly cycle?: number }, scope?: ScopeQuery) => Promise<string>
    board: (scope?: ScopeQuery) => Promise<string>
    claim: (intent: number, scope?: ScopeQuery, files?: readonly string[]) => Promise<string>
    claimNext: (scope?: ScopeQuery, files?: readonly string[]) => Promise<string>
    commitWork: (intent: number, message: string, scope?: ScopeQuery) => Promise<string>
    complete: (intent: number, args: { readonly handoff?: string; readonly note?: string; readonly outcome?: string; readonly split?: readonly (readonly string[])[] }, scope?: ScopeQuery) => Promise<string>
    conflicts: (paths: readonly string[], scope?: ScopeQuery) => Promise<string>
    decideFinding: (input: DecideFindingInput, scope?: ScopeQuery) => Promise<FindingView>
    handoff: (intent: number, scope?: ScopeQuery) => Promise<string>
    listFindings: (input: FindingReadInput, scope?: ScopeQuery) => Promise<readonly FindingSeatRow[]>
    notify: (input: PersonNoticeInput, scope?: ScopeQuery) => Promise<string>
    raiseFinding: (input: RaiseFindingInput, scope?: ScopeQuery) => Promise<FindingView>
    recordReview: (input: ReviewInput, scope?: ScopeQuery) => Promise<EvidenceRecord>
    release: (intent: number, args: { readonly blocked?: boolean; readonly forPerson?: boolean; readonly reason?: string }, scope?: ScopeQuery) => Promise<string>
    repairFinding: (input: RepairFindingInput, scope?: ScopeQuery) => Promise<FindingView>
    reviewCandidates: (intent: number, scope?: ScopeQuery) => Promise<readonly ReviewCandidate[]>
    runCheck: (intent: number, args: { readonly commit?: string; readonly name?: string }, scope?: ScopeQuery) => Promise<string>
    send: (args: { readonly text: string; readonly to: string; readonly wake?: boolean }, scope?: ScopeQuery) => Promise<string>
    status: (scope?: ScopeQuery) => Promise<string>
  }
  readonly tools: {
    register: (spec: ToolSpec) => () => void
  }
  readonly ui: {
    readonly blocks: PanelBlocks
    register: (spec: UiSpec) => () => void
  }
  readonly workspace: {
    readonly branch: null | string
    readonly root: null | string
  }
}

export interface HarnessPlugin {
  readonly config?: Readonly<Record<string, unknown>>
  readonly manifest: PluginManifest
  readonly plugin: any
}

export interface HarnessPluginModule<Config = Record<string, unknown>> {
  apply: (ctx: HarnessContext, config: Config) => Promise<void> | void
  readonly inject?: readonly string[]
  readonly name: string
  readonly provide?: readonly string[] | string
}

export type HookEvent = "postToolUse" | "postTurn" | "preToolUse" | "preTurn"

export type HookHandler = (invocation: HookInvocation) => HookVerdictLike | Promise<HookVerdictLike>

export interface HookInvocation {
  readonly arguments?: unknown
  readonly event: HookEvent
  readonly result?: ToolResult
  readonly scope: ScopeQuery
  readonly toolName?: string
}

export interface HookSpec {
  readonly event: HookEvent
  handle: HookHandler
  readonly match?: readonly string[]
  readonly priority?: number
  readonly scope?: CapabilityScope
  readonly timeoutMs?: number
}

export type HookVerdictLike = void | { decision: "allow" } | { decision: "ask"; reason: string } | { decision: "deny"; reason: string }

export interface HttpAuth {
  readonly scopes?: readonly string[]
  readonly secret: string
}

export interface HttpRequestInit {
  readonly auth?: HttpAuth
  readonly body?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly method?: string
  readonly timeoutMs?: number
}

export interface IntakeObservation {
  readonly firing: string
  readonly goal: string
  readonly part: "ci" | "pr"
}

export type IosAction = { angleDegrees: number; center: PixelPoint; durationMs: number; frameId?: string; kind: "rotateGesture"; radius: number } | { button: "home" | "lock" | "side"; durationMs: number; kind: "button" } | { center: PixelPoint; durationMs: number; endDistance: number; frameId?: string; kind: "pinch"; startDistance: number } | { count: number; key: IosKey; kind: "key" } | { durationMs: number; frameId?: string; from: PixelPoint; kind: "swipe"; to: PixelPoint } | { durationMs: number; frameId?: string; kind: "longPress"; x: number; y: number } | { frameId: string; intervalMs: number; kind: "tapSequence"; points: readonly PixelPoint[] } | { frameId?: string; kind: "drag"; path: readonly TimedPoint[] } | { frameId?: string; kind: "tap"; x: number; y: number } | { kind: "keyboard"; visible: boolean } | { kind: "rotateDevice"; orientation: IosOrientation } | { kind: "text"; text: string }

export type IosAppearance = "dark" | "light" | "unknown" | "unsupported"

export interface IosFrame {
  readonly frameId: string
  readonly height: number
  readonly inputMethod?: string
  readonly mimeType: "image/png"
  readonly rotation?: 0 | 1 | 2 | 3
  readonly udid: string
  readonly url: string
  readonly width: number
}

export type IosKey = "delete" | "down" | "left" | "return" | "right" | "selectAll" | "undo" | "up"

export type IosOrientation = "landscapeLeft" | "landscapeRight" | "portrait" | "portraitUpsideDown"

export interface IosSetup {
  readonly available: boolean
  readonly code: "developerDirectory" | "firstLaunch" | "license" | "platformMissing" | "ready" | "runtimeMissing" | "serviceUnavailable" | "unsupportedHost" | "xcodeMissing"
  readonly developerDirectory?: string
  readonly message: string
  readonly xcodeVersion?: string
}

export interface LogQuery {
  bundleId: string
  filter?: string
  level?: "debug" | "default" | "error" | "fault" | "info"
  lines?: number
  process?: string
  since?: string
}

export interface Motion {
  readonly frames: (SmallPicture & { elapsedMs: number })[]
  readonly requested: number
}

export interface MotionOptions {
  readonly durationMs?: number
  readonly frames?: number
  readonly holdMs?: number
  readonly intervalMs?: number
  readonly touch?: boolean
}

export interface NetworkEntry {
  readonly bytes?: number
  readonly error?: string
  readonly method: string
  readonly mimeType?: string
  readonly requestId: string
  readonly resourceType?: string
  readonly status?: number
  readonly statusText?: string
  readonly url: string
}

export interface PanelBlock {
  readonly type: string
  readonly [key: string]: unknown
}

export interface PanelBlocks {
  actions: (buttons: readonly PanelButton[]) => PanelBlock
  chart: (chart: PanelChart) => PanelBlock
  keyValue: (entries: Readonly<Record<string, number | string>> | readonly { readonly label: string; readonly value: number | string }[]) => PanelBlock
  list: (items: readonly (PanelListItem | string)[]) => PanelBlock
  markdown: (text: string) => PanelBlock
  media: (media: PanelMedia) => PanelBlock
  progress: (progress: PanelProgress) => PanelBlock
  table: (table: PanelTable) => PanelBlock
}

export interface PanelButton {
  readonly argument?: string
  readonly command: string
  readonly label: string
}

export interface PanelChart {
  readonly kind: "bar" | "line"
  readonly label: string
  readonly points: readonly (number | { readonly label?: string; readonly value: number })[]
  readonly value?: string
}

export interface PanelListItem {
  readonly done?: boolean
  readonly hint?: string
  readonly label: string
}

export interface PanelMedia {
  readonly alt?: string
  readonly artifact: string
  readonly caption?: string
  readonly kind?: "image" | "video"
}

export interface PanelProgress {
  readonly fraction: null | number
  readonly label: string
  readonly value?: string
}

export interface PanelTable {
  readonly caption?: string
  readonly columns: readonly (PanelTableColumn | string)[]
  readonly rows: readonly (Readonly<Record<string, number | string>> | readonly (number | string)[])[]
}

export interface PanelTableColumn {
  readonly align?: "end" | "start"
  readonly key: string
  readonly label: string
}

export interface PersonNoticeInput {
  readonly body?: string
  readonly task?: string
  readonly title: string
  readonly where: PersonNoticeWhere
}

export type PersonNoticeWhere = "composer" | "inbox"

export interface PictureEngine {
  compare: (input: Comparison, scope: ScopeQuery) => Promise<SavedPicture & { url: string }>
  report: (input: PlayInput, errors: string[], scope: ScopeQuery) => Promise<PlayReport>
  save: (url: string, name: string, scope: ScopeQuery) => Promise<SavedPicture>
}

export type PixelPoint = {
  x: number
  y: number
}

export interface PlayInput {
  readonly confidence: "sure" | "unsure"
  readonly pictures: readonly string[]
  readonly steps: string
  readonly title: string
  readonly where: string
}

export interface PlayReport {
  readonly at: number
  readonly commit: null | string
  readonly confidence: "sure" | "unsure"
  readonly consoleErrors: readonly string[]
  readonly id: string
  readonly kind: "play"
  readonly pictures: readonly string[]
  readonly steps: string
  readonly tester: string
  readonly title: string
  readonly turn: string
  readonly where: string
}

export interface PluginActionDeclaration {
  readonly audience?: "private" | "public"
  readonly default?: "act" | "ask" | "observe" | "off"
  readonly fromNowOn?: boolean
  readonly id: string
  readonly sentence: string
  readonly undoable: boolean
}

export interface PluginAppManifest {
  readonly entry: string
  readonly icon?: string
}

export interface PluginManifest {
  readonly actions?: readonly PluginActionDeclaration[]
  readonly app?: PluginAppManifest
  readonly configSchema?: Readonly<Record<string, unknown>>
  readonly description?: string
  readonly engines?: {
    readonly harnessdesk: string
  }
  readonly id: string
  readonly name: string
  readonly offers?: readonly string[]
  readonly permissions?: {
    readonly agents?: {
      readonly invoke: boolean
    }
    readonly android?: boolean
    readonly app?: boolean
    readonly appCommands?: readonly string[]
    readonly browser?: boolean
    readonly calls?: readonly string[]
    readonly computer?: boolean
    readonly editor?: boolean
    readonly forge?: boolean | { readonly publish?: boolean; readonly write?: boolean }
    readonly ios?: boolean
    readonly network?: {
      readonly hosts: readonly string[]
    }
    readonly secrets?: readonly (PluginSecretDeclaration | string)[]
    readonly shell?: PluginProgramGrant | boolean
    readonly storage?: boolean
    readonly team?: boolean
    readonly ui?: {
      readonly contribute: boolean
      readonly phone?: boolean
    }
    readonly workspace?: {
      readonly read: boolean
      readonly write: boolean
    }
  }
  readonly proposedApi?: readonly string[]
  readonly requires?: PluginRequirements
  readonly source?: PluginSource
  readonly toolsDescription?: string
  readonly version?: string
}

export interface PluginManifestFile {
  readonly actions?: readonly PluginActionDeclaration[]
  readonly app?: {
    readonly entry: string
    readonly icon?: string
  }
  readonly configSchema?: Readonly<Record<string, unknown>>
  readonly description?: string
  readonly engines?: {
    readonly harnessdesk?: null | string
  }
  readonly id: string
  readonly main?: string
  readonly name?: string
  readonly offers?: readonly string[]
  readonly permissions?: PluginManifestPermissions
  readonly proposedApi?: readonly string[]
  readonly requires?: {
    readonly os?: readonly string[]
    readonly programs?: readonly string[]
  }
  readonly toolsDescription?: string
  readonly version?: string
}

export interface PluginManifestPermissions {
  readonly agents?: {
    readonly invoke?: boolean
  }
  readonly android?: boolean
  readonly app?: boolean
  readonly appCommands?: readonly string[]
  readonly browser?: boolean
  readonly calls?: readonly string[]
  readonly computer?: boolean
  readonly editor?: boolean
  readonly forge?: boolean | { readonly publish?: boolean; readonly write?: boolean }
  readonly ios?: boolean
  readonly network?: {
    readonly hosts?: readonly string[]
  }
  readonly secrets?: readonly (PluginManifestSecret | string)[]
  readonly shell?: boolean | { readonly env?: readonly string[]; readonly programs: readonly string[] }
  readonly storage?: boolean
  readonly team?: boolean
  readonly ui?: {
    readonly contribute?: boolean
    readonly phone?: boolean
  }
  readonly workspace?: {
    readonly read?: boolean
    readonly write?: boolean
  }
}

export interface PluginManifestSecret {
  readonly header?: string
  readonly hosts?: readonly string[]
  readonly kind: "asc-jwt" | "basic" | "bearer" | "google-service-account"
  readonly label?: string
  readonly name: string
  readonly query?: string
  readonly read?: boolean
}

export interface PluginProgramGrant {
  readonly env?: readonly string[]
  readonly programs: readonly string[]
}

export interface PluginRequirements {
  readonly os?: readonly ("linux" | "macos" | "windows")[]
  readonly programs?: readonly string[]
}

export interface PluginSecretDeclaration {
  readonly header?: string
  readonly hosts?: readonly string[]
  readonly kind: "asc-jwt" | "basic" | "bearer" | "google-service-account"
  readonly label: string
  readonly name: string
  readonly query?: string
  readonly read?: true
}

export type PluginSource = { readonly commit: string; readonly directory?: string; readonly kind: "git"; readonly ref: string; readonly url: string } | { readonly integrity?: string; readonly kind: "npm"; readonly specifier: string; readonly version?: string } | { readonly kind: "builtin" } | { readonly kind: "local"; readonly path: string }

export interface PointerOptions {
  readonly button?: "left" | "middle" | "right"
  readonly count?: number
  readonly modifiers?: readonly string[]
}

export type PointerTarget = { readonly ref: string } | { readonly x: number; readonly y: number }

export interface RaiseFindingInput {
  readonly anchor?: FindingAnchor
  readonly blocking: boolean
  readonly body: string
  readonly candidate: string
  readonly category: FindingCategory
  readonly intent: number
  readonly related?: string
  readonly request: string
  readonly title: string
}

export interface ReadPageOptions {
  readonly filter?: "all" | "interactive"
  readonly format?: "text" | "tree"
  readonly maxChars?: number
  readonly query?: string
}

export interface RepairFindingInput {
  readonly expected: number
  readonly finding: string
  readonly intent: number
  readonly note: string
  readonly request: string
}

export interface Restored {
  readonly at: number
}

export interface ReviewCandidate {
  readonly at: string
  readonly branch: null | string
  readonly card: number
  readonly evidence: readonly string[]
  readonly holder?: string
  readonly id: string
  readonly landed?: FlowLanded
  readonly outcomes?: readonly string[]
  readonly recommended?: true
  readonly reviewTarget?: ReviewTargetBinding
  readonly unchanged?: true
  readonly unreviewed?: {
    readonly approved: string
  }
}

export interface ReviewInput {
  readonly against?: readonly string[]
  readonly candidate: string
  readonly intent: number
  readonly verdict: string
}

export interface ReviewTargetBinding {
  readonly baseRef: string
  readonly baseTip: string
  readonly head: string
  readonly number: number
  readonly repository: string
}

export type RuntimeId = string & { readonly [brand]: "RuntimeId" }

export interface SavedPicture {
  readonly id: string
  readonly name: string
  readonly path: string
}

export interface ScopeQuery {
  readonly enterCheckout?: boolean
  readonly noPlace?: string
  readonly runtime?: RuntimeId
  readonly sessionId?: SessionId
  readonly turnId?: TurnId
  readonly workspaceRoot?: string
}

export interface ScreenshotOptions {
  readonly fullPage?: boolean
  readonly ref?: string
}

export type ServerRequest = { action: "list" } | { action: "logs"; errorsOnly?: boolean; lines?: number; name?: string; search?: string } | { action: "start"; command?: string; name?: string; readyPattern?: string; timeoutMs?: number } | { action: "stop"; name?: string }

export type SessionId = string & { readonly [brand]: "SessionId" }

export interface ShellResult {
  readonly exitCode: number
  readonly stderr: string
  readonly stdout: string
}

export interface SimDevice {
  readonly name: string
  readonly runtime: string
  readonly state: string
  readonly udid: string
}

export interface SmallPicture {
  readonly factor: number
  readonly url: string
}

export type TimedPoint = {
  tMs: number
  x: number
  y: number
}

export interface ToolConsent {
  readonly action: null | string
  readonly details: readonly ConsentDetail[]
  readonly mode: "act" | "observe"
  readonly sentence: string
}

export type ToolResult = { readonly content: readonly ToolResultPart[]; readonly ok: true } | { readonly error: string; readonly ok: false }

export type ToolResultPart = { readonly mimeType?: string; readonly type: "image"; readonly url: string } | { readonly text: string; readonly type: "text" }

export interface ToolSpec {
  readonly action?: string
  readonly description: string
  execute: (args: never, scope: ScopeQuery, consent?: ToolConsent) => unknown
  readonly inputSchema: Readonly<Record<string, unknown>>
  readonly name: string
  readonly namespace?: string
  readonly requiresApproval?: boolean
  readonly scope?: CapabilityScope
  readonly title?: string
}

export type TurnId = string & { readonly [brand]: "TurnId" }

export interface UiDecoration {
  readonly fromLine: number
  readonly message?: string
  readonly severity: "error" | "hint" | "info" | "warning"
  readonly toLine?: number
}

export type UiDock = "bottom" | "right" | "sidebar"

export type UiSlot = "composer.action" | "composer.row" | "conversation.hero" | "conversation.item" | "details.tab" | "session.header" | "settings.section" | "sidebar.header" | "sidebar.panel" | "status.bar"

export interface UiSpec {
  readonly card?: string
  readonly component: string
  readonly data?: unknown
  readonly icon?: string
  readonly label: string
  readonly mounts?: readonly UiDock[]
  readonly order?: number
  readonly scope?: CapabilityScope
  readonly slot: UiSlot
  readonly surfaces?: readonly UiSurface[]
}

export type UiSurface = "desk" | "phone"

export interface WaitOptions {
  readonly gone?: string
  readonly ms?: number
  readonly selector?: string
  readonly text?: string
  readonly timeoutMs?: number
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface AppApi {
  onMessage: (method: string, handler: AppHandler) => () => void
  post: (name: string, data?: unknown) => Promise<number>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface AppCall {
  readonly signal: AbortSignal
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type AppHandler = (params: AppJson, call: AppCall) => unknown

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type AppJson = boolean | null | number | readonly AppJson[] | string | { readonly [key: string]: AppJson }

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ArtifactFacts {
  readonly build?: string
  readonly commit?: string
  readonly createdAt: number
  readonly id: string
  readonly job?: string
  readonly kind: ArtifactKind
  readonly mimeType: string
  readonly name: string
  readonly plugin: string
  readonly project?: string
  readonly reference: string
  readonly retention: ArtifactRetention
  readonly sha256: string
  readonly size: number
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type ArtifactKind = "archive" | "audio" | "document" | "image" | "other" | "video"

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ArtifactPutSpec {
  readonly build?: string
  readonly bytes?: Uint8Array<ArrayBufferLike>
  readonly kind?: ArtifactKind
  readonly mimeType?: string
  readonly name: string
  readonly path?: string
  readonly retention?: ArtifactRetention
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ArtifactRange {
  readonly length?: number
  readonly offset?: number
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type ArtifactRetention = { readonly days: number } | { readonly keep: number }

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ArtifactsApi {
  list: (filter?: { readonly job?: string; readonly kind?: ArtifactKind }) => Promise<readonly ArtifactFacts[]>
  open: (reference: string, range?: ArtifactRange) => Promise<Uint8Array<ArrayBufferLike>>
  put: (spec: ArtifactPutSpec) => Promise<ArtifactFacts>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface BinaryApi {
  fetch: (url: string, init?: BinaryRequestInit) => Promise<BinaryResponse>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface BinaryRequestInit {
  readonly auth?: HttpAuth
  readonly body?: Uint8Array<ArrayBufferLike> | string
  readonly headers?: Readonly<Record<string, string>>
  readonly maxBytes?: number
  readonly method?: string
  readonly timeoutMs?: number
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface BinaryResponse {
  readonly bytes: Uint8Array<ArrayBufferLike>
  readonly headers: Readonly<Record<string, string>>
  readonly status: number
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ConfigApi {
  get: () => Promise<Readonly<Record<string, unknown>>>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type ConsentAnsweredBy = "deadline" | "host" | "person" | "policy"

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ConsentApi {
  request: (input: ConsentRequest) => Promise<ConsentResponse>
  use: (token: string, spend: ConsentSpendRequest) => Promise<boolean>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ConsentRequest {
  readonly action: string
  readonly deadline?: number | string
  readonly details?: Readonly<Record<string, boolean | number | string>>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ConsentResponse {
  readonly answer: ConsentVerdict
  readonly mode: "act" | "ask" | "observe" | "off"
  readonly reason?: string
  readonly token?: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ConsentSpendRequest {
  readonly action: string
  readonly details?: Readonly<Record<string, boolean | number | string>>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type ConsentVerdict = "no" | "observe" | "yes"

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface FileRange {
  readonly length?: number
  readonly offset?: number
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface FilesApi {
  mkdir: (path: string) => Promise<void>
  read: (path: string, range?: FileRange) => Promise<Uint8Array<ArrayBufferLike>>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface FlowStepIdentity {
  readonly card: number
  readonly kind: "consent" | "job"
  readonly operation: string
  readonly role: string
  readonly run: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface FlowsApi {
  define: (id: string, spec: { readonly source: string }) => () => void
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ProposedApis {
  readonly app: AppApi
  readonly artifacts: ArtifactsApi
  readonly binary: BinaryApi
  readonly config: ConfigApi
  readonly consent: ConsentApi
  readonly files: FilesApi
  readonly flows: FlowsApi
  readonly jobs: JobsApi
  readonly notify: NotifyApi
  readonly plugins: PluginsApi
  readonly programs: ProgramsApi
  readonly runRecord: RunRecordApi
  readonly secrets: SecretsApi
  readonly store: StoreApi
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface JobHandle {
  readonly artifacts: {
    put: (spec: ArtifactPutSpec) => Promise<ArtifactFacts>
  }
  readonly id: string
  log: (line: string) => void
  progress: (fraction: null | number, message?: string) => void
  readonly project: null | string
  readonly signal: AbortSignal
  readonly workDir: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface JobKindSpec {
  readonly description?: string
  readonly flowAction?: string
  readonly inputSchema?: Readonly<Record<string, unknown>>
  run: (input: Record<string, unknown>, job: JobHandle) => unknown
  readonly title: string
  readonly waitMs?: number
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface JobsApi {
  define: (kind: string, spec: JobKindSpec) => () => void
  list: () => Promise<readonly PluginJob[]>
  start: (kind: string, input?: Record<string, unknown>) => Promise<PluginJob>
  status: (jobId: string) => Promise<PluginJobStatus>
  stop: (jobId: string) => Promise<boolean>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type NotifyApi = (note: PluginNote) => Promise<PluginNoteResult>

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface PluginCallStatus {
  readonly installed: boolean
  readonly on: boolean
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface PluginJob {
  readonly artifacts: readonly string[]
  readonly conversation?: {
    readonly runtime: string
    readonly sessionId: string
  }
  readonly createdAt: number
  readonly endedAt?: number
  readonly error?: string
  readonly flow?: FlowStepIdentity
  readonly id: string
  readonly kind: string
  readonly plugin: string
  readonly progress?: PluginJobProgress
  readonly project?: string
  readonly result?: unknown
  readonly startedAt?: number
  readonly startedBy: PluginJobStarter
  readonly state: PluginJobState
  readonly title: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface PluginJobProgress {
  readonly fraction: null | number
  readonly message?: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type PluginJobStarter = "agent" | "flow" | "person" | "plugin"

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type PluginJobState = "cancelled" | "failed" | "interrupted" | "queued" | "running" | "succeeded"

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface PluginJobStatus {
  readonly artifacts: readonly ArtifactFacts[]
  readonly job: PluginJob
  readonly log: string
  readonly logTruncated: boolean
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface PluginNote {
  readonly card?: string
  readonly title: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface PluginNoteResult {
  readonly status: "folded" | "sent"
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface PluginSecretDescription {
  readonly owner?: PluginSecretOwner
  readonly ownerName?: string
  readonly role?: string
  readonly set: boolean
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type PluginSecretOwner = "lead" | "person"

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type PluginSecretValue = { readonly issuerId: string; readonly keyId: string; readonly kind: "asc-jwt"; readonly privateKey: string } | { readonly kind: "basic"; readonly password: string; readonly username: string } | { readonly kind: "bearer"; readonly token: string } | { readonly kind: "google-service-account"; readonly serviceAccount: string }

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface PluginsApi {
  call: (plugin: string, tool: string, args?: unknown) => Promise<ToolResult>
  caller: () => null | { readonly plugin: string }
  status: (plugin: string) => Promise<PluginCallStatus>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ProgramRunOptions {
  readonly cwd?: string
  readonly env?: Readonly<Record<string, string>>
  readonly onOutput?: (text: string, stream: ProgramStream) => void
  readonly timeoutMs?: number
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type ProgramStream = "stderr" | "stdout"

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface ProgramsApi {
  run: (command: string, args?: readonly string[], options?: ProgramRunOptions) => Promise<ShellResult>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface RunRecordApi {
  read: (query?: RunRecordQuery) => Promise<RunRecordView>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type RunRecordChange = "add" | "delete" | "move" | "update"

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface RunRecordConsent {
  readonly action: null | string
  readonly answer: "no" | "observe" | "spent" | "withdrawn" | "yes"
  readonly at: number
  readonly by: ConsentAnsweredBy
  readonly conversation?: {
    readonly runtime: string
    readonly sessionId: string
  }
  readonly kind: "consent"
  readonly mode: "act" | "ask" | "observe" | "off"
  readonly plugin: string
  readonly reason?: string
  readonly sentence: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface RunRecordDelivered {
  readonly at: number
  readonly commit: null | string
  readonly files: readonly RunRecordFile[]
  readonly kind: "delivered"
  readonly turn: RunRecordTurnRef
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export type RunRecordEntry = RunRecordConsent | RunRecordDelivered | RunRecordJob | RunRecordPublication | RunRecordTurn

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface RunRecordFile {
  readonly artifact: string
  readonly path: string
  readonly sha256: string
  readonly size: number
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface RunRecordJob {
  readonly artifacts: readonly string[]
  readonly at: number
  readonly commit: null | string
  readonly conversation?: {
    readonly runtime: string
    readonly sessionId: string
  }
  readonly error?: string
  readonly job: string
  readonly jobKind: string
  readonly kind: "job"
  readonly plugin: string
  readonly startedAt?: number
  readonly startedBy: PluginJobStarter
  readonly state: PluginJobState
  readonly title: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface RunRecordPublication {
  readonly approval: null | { readonly at?: number; readonly by: "ceiling" | "person" | "standing" | "steered" }
  readonly at: number
  readonly branch?: string
  readonly by: "lead-goal" | "person" | "session"
  readonly conversation?: {
    readonly runtime: string
    readonly sessionId: string
  }
  readonly kind: "publication"
  readonly number?: number
  readonly op: string
  readonly outcome: "observed-merged" | "ok" | "unknown"
  readonly repository: string
  readonly sha?: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface RunRecordQuery {
  readonly before?: number
  readonly kinds?: readonly ("consent" | "delivered" | "job" | "publication" | "turn")[]
  readonly limit?: number
  readonly sessionId?: string
  readonly turnId?: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface RunRecordTurn {
  readonly at: number
  readonly changed: readonly { readonly change: RunRecordChange; readonly from?: string; readonly path: string }[]
  readonly kind: "turn"
  readonly more?: number
  readonly outside?: number
  readonly turn: RunRecordTurnRef
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface RunRecordTurnRef {
  readonly runtime: string
  readonly sessionId: string
  readonly turnId: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface RunRecordView {
  readonly entries: readonly RunRecordEntry[]
  readonly more: boolean
  readonly project: string
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface SecretsApi {
  describe: (name: string) => Promise<PluginSecretDescription>
  read: (name: string) => Promise<PluginSecretValue>
}

/** Proposed: a plugin gets it only by naming it in its manifest's `proposedApi`, and any release may change it. */
export interface StoreApi {
  delete: (key: string) => Promise<boolean>
  get: <T = unknown>(key: string) => Promise<T | undefined>
  keys: (prefix?: string) => Promise<readonly string[]>
  set: (key: string, value: unknown) => Promise<void>
}
