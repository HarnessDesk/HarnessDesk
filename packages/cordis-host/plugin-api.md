# Plugin API surface

Version 1.14.0. Written by `pnpm plugin-api` from the sources; do not edit it by hand.

Every member a plugin can reach, one line each: what `ctx` offers (`HarnessContext`), the plugin definition (`HarnessPluginModule`, `HarnessPlugin`) and `harnessdesk.plugin.json` (`PluginManifestFile`), with each named type they use from `cordis-host` and `protocol` listed under its own name. `readonly` and `?` are as declared; `{…}` is a group whose members follow it. `docs/extending.md` says what the version promises and which step a change needs.

## Stable

```text
AndroidAction: type = { center: PixelPoint; durationMs: number; endDistance: number; frameId?: string; kind: "pinch"; startDistance: number } | { durationMs: number; frameId?: string; from: PixelPoint; kind: "swipe"; to: PixelPoint } | { durationMs: number; frameId?: string; kind: "longPress"; x: number; y: number } | { frameId?: string; kind: "drag"; path: readonly TimedPoint[] } | { kind: "rotateDevice"; orientation: IosOrientation }
AndroidDevice: interface
readonly AndroidDevice.description: string
readonly AndroidDevice.serial: string
readonly AndroidDevice.state: string
AskAnswer: interface
readonly AskAnswer.agentName: string
readonly AskAnswer.text: string
readonly AskAnswer.truncated: boolean
AskInput: interface
readonly AskInput.agent: string
readonly AskInput.context: null | string
readonly AskInput.question: string
BuildQuery: interface
BuildQuery.destination?: string
BuildQuery.scheme: string
CapabilityScope: type = { readonly kind: "agent"; readonly runtime: RuntimeId } | { readonly kind: "global" } | { readonly kind: "session"; readonly sessionId: SessionId } | { readonly kind: "turn"; readonly sessionId: SessionId; readonly turnId: TurnId } | { readonly kind: "workspace"; readonly root: string }
CardRef: interface
readonly CardRef.board: string
readonly CardRef.id: number
CdpEvent: interface
readonly CdpEvent.method: string
readonly CdpEvent.params: Record<string, unknown>
CheckRun: interface
readonly CheckRun.name: string
readonly CheckRun.state: "cancelled" | "failed" | "passed" | "pending" | "skipped"
readonly CheckRun.url: null | string
CommandHandler: type = (argument: string, scope: ScopeQuery) => Promise<void> | void
CommandSpec: interface
readonly CommandSpec.action?: string
readonly CommandSpec.argumentHint?: string
readonly CommandSpec.description: string
readonly CommandSpec.name: string
CommandSpec.run: CommandHandler
readonly CommandSpec.scope?: CapabilityScope
Comparison: interface
Comparison.labels: string[]
Comparison.markChanges?: boolean
Comparison.pictures: string[]
Comparison.saveAs?: string
ComputerAction: type = { readonly button?: "left" | "right"; readonly count?: number; readonly kind: "click"; readonly modifiers?: readonly ComputerModifier[]; readonly ref?: string; readonly x?: number; readonly y?: number } | { readonly count?: number; readonly key: string; readonly kind: "key"; readonly modifiers?: readonly ComputerModifier[] } | { readonly deltaX: number; readonly deltaY: number; readonly kind: "scroll"; readonly x?: number; readonly y?: number } | { readonly from: ComputerPoint; readonly kind: "drag"; readonly to: ComputerPoint } | { readonly kind: "type"; readonly ref?: string; readonly text: string }
ComputerApp: interface
readonly ComputerApp.bundleId: string
readonly ComputerApp.frontmost: boolean
readonly ComputerApp.name: string
readonly ComputerApp.pid: null | number
ComputerCapability: interface
ComputerCapability.apps: () => Promise<readonly ComputerApp[]>
ComputerCapability.interact: (app: string, action: ComputerAction) => Promise<ComputerFrame>
ComputerCapability.open: (app: string) => Promise<ComputerFrame>
ComputerCapability.read: (app: string, query?: string) => Promise<{ outline: string }>
ComputerCapability.screenshot: (app?: string) => Promise<ComputerFrame>
ComputerFrame: interface
readonly ComputerFrame.app: string
readonly ComputerFrame.height: number
readonly ComputerFrame.scale: number
readonly ComputerFrame.url: string
readonly ComputerFrame.width: number
ComputerModifier: type = "command" | "control" | "option" | "shift"
ComputerPoint: interface
readonly ComputerPoint.x: number
readonly ComputerPoint.y: number
ConsentDetail: interface
readonly ConsentDetail.full?: string
readonly ConsentDetail.key: string
readonly ConsentDetail.label: string
readonly ConsentDetail.value: string
ConsoleEntry: interface
readonly ConsoleEntry.level: string
readonly ConsoleEntry.line?: number
readonly ConsoleEntry.text: string
readonly ConsoleEntry.url?: string
ContextChip: interface
readonly ContextChip.description?: string
readonly ContextChip.icon?: ContextChipIcon
readonly ContextChip.match?: string
readonly ContextChip.prompt?: string
readonly ContextChip.requiresTeam?: boolean
readonly ContextChip.suggests?: boolean
ContextChipIcon: type = "check" | "diff" | "image" | "issue" | "team" | "terminal"
ContextImage: interface
readonly ContextImage.dataUrl: string
readonly ContextImage.name?: string
ContextResolution: type = string | { readonly image?: ContextImage; readonly text?: string }
ContextResolver: type = (scope: ScopeQuery, ref?: string) => ContextResolution | Promise<ContextResolution>
ContextSpec: interface
readonly ContextSpec.chip?: ContextChip
readonly ContextSpec.form?: "instructions" | "resource"
readonly ContextSpec.label: string
readonly ContextSpec.mimeType?: string
ContextSpec.resolve: ContextResolver
readonly ContextSpec.scope?: CapabilityScope
ContextSpec.suggest?: ContextSuggester
ContextSuggester: type = (scope: ScopeQuery, query: string) => Promise<readonly ContextSuggestion[]> | readonly ContextSuggestion[]
ContextSuggestion: interface
readonly ContextSuggestion.detail?: string
readonly ContextSuggestion.ref: string
readonly ContextSuggestion.state?: string
readonly ContextSuggestion.title: string
DecideFindingInput: interface
readonly DecideFindingInput.candidate: string
readonly DecideFindingInput.expected: number
readonly DecideFindingInput.finding: string
readonly DecideFindingInput.intent: number
readonly DecideFindingInput.note: string
readonly DecideFindingInput.request: string
readonly DecideFindingInput.state: "open" | "repaired" | "withdrawn"
DeviceSize: type = "foldable" | "large" | "small" | "tablet"
EditorEdit: interface
readonly EditorEdit.fromLine: number
readonly EditorEdit.text: string
readonly EditorEdit.toLine?: number
EditorEvent: type = { readonly at: number; readonly hash: string; readonly kind: "saved"; readonly path: string } | { readonly at: number; readonly kind: "changed"; readonly path: string } | { readonly at: number; readonly kind: "closed"; readonly path: string } | { readonly at: number; readonly kind: "opened"; readonly path: string }
EmulateOptions: interface
readonly EmulateOptions.colorScheme?: "dark" | "light"
readonly EmulateOptions.deviceScaleFactor?: number
readonly EmulateOptions.height?: number
readonly EmulateOptions.mobile?: boolean
readonly EmulateOptions.offline?: boolean
readonly EmulateOptions.reset?: boolean
readonly EmulateOptions.screenshot?: "small" | boolean
readonly EmulateOptions.touch?: boolean
readonly EmulateOptions.userAgent?: string
readonly EmulateOptions.width?: number
EmulateResult: interface
readonly EmulateResult.factor?: number
readonly EmulateResult.height: number
readonly EmulateResult.scale?: number
readonly EmulateResult.screenshot?: string
readonly EmulateResult.width: number
Evidence: type = { readonly added: number; readonly commits?: readonly string[]; readonly dirty?: boolean; readonly files: number; readonly from: string; readonly kind: "diff"; readonly removed: number; readonly to: string } | { readonly advisory?: true; readonly at: string; readonly counted?: boolean; readonly digest?: string; readonly dirty: boolean; readonly exit: null | number; readonly kind: "check"; readonly name: string; readonly run: string; readonly tail: string; readonly timedOut: boolean } | { readonly against?: readonly string[]; readonly at: string; readonly by: string; readonly kind: "review"; readonly reviewTarget?: ReviewTargetBinding; readonly verdict: string } | { readonly at: string; readonly checks: readonly CheckRun[]; readonly kind: "ci" } | { readonly at: string; readonly id: string; readonly kind: "finding"; readonly state: "open" | "repaired" | "withdrawn" } | { readonly exact: boolean; readonly kind: "spend"; readonly turns: number; readonly usd: number } | { readonly head: string; readonly kind: "pr"; readonly number: number; readonly state: "closed" | "merged" | "open"; readonly url: null | string }
EvidenceCheckout: interface
readonly EvidenceCheckout.branch: null | string
readonly EvidenceCheckout.cwd: string
EvidenceRecord: interface
readonly EvidenceRecord.card?: CardRef | null
readonly EvidenceRecord.checkout?: EvidenceCheckout | null
readonly EvidenceRecord.fact: Evidence
readonly EvidenceRecord.finding?: FindingDetail | null
readonly EvidenceRecord.id: string
readonly EvidenceRecord.intake?: IntakeObservation | null
readonly EvidenceRecord.observedAt: number
readonly EvidenceRecord.posted?: null | { readonly comment: number; readonly pr: number }
readonly EvidenceRecord.restored?: Restored | null
readonly EvidenceRecord.round?: null | number
readonly EvidenceRecord.seat?: null | string
FindingAnchor: interface
readonly FindingAnchor.line: number
readonly FindingAnchor.path: string
readonly FindingAnchor.side: "LEFT" | "RIGHT"
FindingCategory: type = "ordinary" | "regression" | "security"
FindingDetail: interface
readonly FindingDetail.event: FindingEvent
readonly FindingDetail.operation: string
readonly FindingDetail.origin: FindingOrigin
readonly FindingDetail.sequence: number
readonly FindingDetail.version: 1
FindingEvent: type = { readonly anchor: FindingAnchor | null; readonly blocking: boolean; readonly body: string; readonly category: FindingCategory; readonly kind: "raise"; readonly related: null | string; readonly title: string } | { readonly by: "person" | "seat"; readonly kind: "verdict"; readonly note: string; readonly state: "open" | "repaired" | "withdrawn" } | { readonly from: string; readonly kind: "carry"; readonly receipt: string; readonly to: string } | { readonly kind: "post"; readonly location: FindingPost } | { readonly kind: "repair"; readonly note: string }
FindingOrigin: interface
readonly FindingOrigin.at: string
readonly FindingOrigin.card: number
readonly FindingOrigin.goal: string
readonly FindingOrigin.round: number
readonly FindingOrigin.run: string
readonly FindingOrigin.seat: string
FindingPost: interface
readonly FindingPost.comment: number
readonly FindingPost.kind: "issue-comment" | "review-comment"
readonly FindingPost.operation: string
readonly FindingPost.pr: number
readonly FindingPost.repo: string
readonly FindingPost.url: string
FindingReadInput: interface
readonly FindingReadInput.filter?: "all" | "blocking" | "open"
readonly FindingReadInput.intent: number
FindingSeatRow: interface
readonly FindingSeatRow.activeBlocking?: boolean
readonly FindingSeatRow.anchor: FindingAnchor | null
readonly FindingSeatRow.blocking: boolean
readonly FindingSeatRow.body: string
readonly FindingSeatRow.category: FindingCategory
readonly FindingSeatRow.decidableNow: boolean
readonly FindingSeatRow.evidence: readonly string[]
readonly FindingSeatRow.id: string
readonly FindingSeatRow.inactiveReason?: string
readonly FindingSeatRow.lifecycle: FindingState
readonly FindingSeatRow.origin: FindingOrigin
readonly FindingSeatRow.ownerGoal: string
readonly FindingSeatRow.personDecides?: true
readonly FindingSeatRow.posted: readonly FindingPost[]
readonly FindingSeatRow.problem: null | string
readonly FindingSeatRow.raisedByYou: boolean
readonly FindingSeatRow.related: null | string
readonly FindingSeatRow.restored: boolean
readonly FindingSeatRow.sequence: number
readonly FindingSeatRow.title: string
FindingState: interface
readonly FindingState.confirmed: boolean
readonly FindingState.repairs: readonly string[]
readonly FindingState.state: "open" | "repaired" | "withdrawn"
FindingView: interface
readonly FindingView.activeBlocking?: boolean
readonly FindingView.anchor: FindingAnchor | null
readonly FindingView.blocking: boolean
readonly FindingView.body: string
readonly FindingView.category: FindingCategory
readonly FindingView.evidence: readonly string[]
readonly FindingView.id: string
readonly FindingView.inactiveReason?: string
readonly FindingView.lifecycle: FindingState
readonly FindingView.origin: FindingOrigin
readonly FindingView.ownerGoal: string
readonly FindingView.posted: readonly FindingPost[]
readonly FindingView.problem: null | string
readonly FindingView.related: null | string
readonly FindingView.restored: boolean
readonly FindingView.sequence: number
readonly FindingView.title: string
FlowLanded: interface
readonly FlowLanded.apart?: true
readonly FlowLanded.at: string
readonly FlowLanded.branch: string
readonly FlowLanded.inPlace?: true
readonly FlowLanded.since: string
readonly FlowLanded.whole?: true
ForgeAssociatedPullRequest: type = { readonly number: number; readonly repository: string; readonly status: "found" } | { readonly status: "ambiguous" } | { readonly status: "none" } | { readonly status: "unavailable" }
ForgeAttribute: interface
readonly ForgeAttribute.branch: string
readonly ForgeAttribute.sha: string
ForgeComment: interface
readonly ForgeComment.body: string
readonly ForgeComment.number: number
readonly ForgeComment.subject: "issue" | "pullRequest"
ForgeCreate: interface
readonly ForgeCreate.base?: string
readonly ForgeCreate.body: string
readonly ForgeCreate.draft?: boolean
readonly ForgeCreate.head: string
readonly ForgeCreate.title: string
ForgeGitEntry: interface
readonly ForgeGitEntry.approval: null | { readonly at?: number; readonly by: "ceiling" | "person" | "standing" | "steered" }
readonly ForgeGitEntry.at: number
readonly ForgeGitEntry.branch?: string
readonly ForgeGitEntry.id: string
readonly ForgeGitEntry.lease?: null | string
readonly ForgeGitEntry.number?: number
readonly ForgeGitEntry.op: "issue.comment" | "observed" | "pr.comment" | "pr.create" | "pr.merge" | "pr.review" | "pr.thread.answer" | "pr.thread.resolve" | "pr.update" | "push"
readonly ForgeGitEntry.outcome: "failed" | "intent" | "observed-merged" | "ok" | "refused" | "rejected" | "unknown"
readonly ForgeGitEntry.previousSha?: null | string
readonly ForgeGitEntry.reason?: string
readonly ForgeGitEntry.repository: string
readonly ForgeGitEntry.requester: ForgeRequester | { readonly kind: "outside" }
readonly ForgeGitEntry.sha?: string
readonly ForgeGitEntry.thread?: string
ForgeIdentity: interface
readonly ForgeIdentity.available: boolean
readonly ForgeIdentity.login: null | string
readonly ForgeIdentity.reason: null | string
readonly ForgeIdentity.via: "app" | "gh"
ForgeMerge: interface
readonly ForgeMerge.body?: string
readonly ForgeMerge.head: string
readonly ForgeMerge.method: "merge" | "rebase" | "squash"
readonly ForgeMerge.number: number
ForgePush: interface
readonly ForgePush.branch: string
readonly ForgePush.expect: "create" | { readonly head: string }
readonly ForgePush.sha: string
ForgeRecordQuery: interface
readonly ForgeRecordQuery.branch?: string
readonly ForgeRecordQuery.limit?: number
readonly ForgeRecordQuery.number?: number
ForgeReference: type = ForgeReferenceFields & { readonly commits?: number; readonly kind: "branch"; readonly number?: number; readonly previousSha: null | string; readonly ref: string; readonly sha: string } | ForgeReferenceFields & { readonly kind: "comment" | "issue" | "pullRequest" | "review"; readonly number: number; readonly previousSha?: undefined; readonly ref?: undefined; readonly sha?: undefined }
ForgeReferenceFields: interface
readonly ForgeReferenceFields.action?: "merged" | "opened" | "posted" | "updated"
readonly ForgeReferenceFields.additions: null | number
readonly ForgeReferenceFields.author: null | string
readonly ForgeReferenceFields.deletions: null | number
readonly ForgeReferenceFields.excerpt: null | string
readonly ForgeReferenceFields.files: null | number
readonly ForgeReferenceFields.kind: "branch" | "comment" | "issue" | "pullRequest" | "review"
readonly ForgeReferenceFields.repo: string
readonly ForgeReferenceFields.signature: null | string
readonly ForgeReferenceFields.state: "closed" | "draft" | "merged" | "open" | null
readonly ForgeReferenceFields.subject?: "issue" | "pullRequest"
readonly ForgeReferenceFields.title: null | string
readonly ForgeReferenceFields.url: string
readonly ForgeReferenceFields.via: "app" | "gh"
ForgeRequester: interface
readonly ForgeRequester.conversation?: null | { readonly runtime: string; readonly sessionId: string; readonly title?: string }
readonly ForgeRequester.id: string
readonly ForgeRequester.kind: "lead-goal" | "person" | "session"
readonly ForgeRequester.seat?: null | { readonly label: string; readonly role: null | string; readonly round: null | number; readonly team: null | string }
ForgeReview: interface
readonly ForgeReview.body: string
readonly ForgeReview.event: "approve" | "comment" | "request-changes"
readonly ForgeReview.number: number
ForgeReviewThread: interface
readonly ForgeReviewThread.answered: boolean
readonly ForgeReviewThread.author: null | string
readonly ForgeReviewThread.body: string
readonly ForgeReviewThread.bot: boolean
readonly ForgeReviewThread.id: string
readonly ForgeReviewThread.line: null | number
readonly ForgeReviewThread.path: null | string
readonly ForgeReviewThread.resolved: boolean
ForgeReviewThreads: interface
readonly ForgeReviewThreads.number: number
readonly ForgeReviewThreads.repository: string
readonly ForgeReviewThreads.state: "closed" | "merged" | "open" | null
readonly ForgeReviewThreads.threads: readonly ForgeReviewThread[]
readonly ForgeReviewThreads.title: null | string
readonly ForgeReviewThreads.truncated?: boolean
readonly ForgeReviewThreads.url: string
ForgeSeat: interface
readonly ForgeSeat.agent: string
readonly ForgeSeat.effort: null | string
readonly ForgeSeat.label: string
readonly ForgeSeat.model: null | string
readonly ForgeSeat.role: null | string
readonly ForgeSeat.round: null | number
readonly ForgeSeat.team: null | string
readonly ForgeSeat.thinking: boolean
readonly ForgeSeat.version: null | string
ForgeThreadSettle: interface
readonly ForgeThreadSettle.answer?: string
readonly ForgeThreadSettle.number: number
readonly ForgeThreadSettle.outcome: "declined" | "fixed"
readonly ForgeThreadSettle.thread: string
ForgeThreadSettled: interface
readonly ForgeThreadSettled.outcome: "already-resolved" | "answered" | "resolved"
readonly ForgeThreadSettled.output: string
readonly ForgeThreadSettled.pullRequest: {…}
readonly ForgeThreadSettled.pullRequest.state: "closed" | "merged" | "open" | null
readonly ForgeThreadSettled.pullRequest.title: null | string
readonly ForgeThreadSettled.pullRequest.url: string
readonly ForgeThreadSettled.repository: string
readonly ForgeThreadSettled.url: null | string
ForgeThreadsQuery: interface
readonly ForgeThreadsQuery.number: number
ForgeUpdate: interface
readonly ForgeUpdate.base?: string
readonly ForgeUpdate.body?: string
readonly ForgeUpdate.number: number
readonly ForgeUpdate.title?: string
ForgeWriteResult: interface
readonly ForgeWriteResult.output: string
readonly ForgeWriteResult.repository: string
HarnessContext: interface
readonly HarnessContext.agents: {…}
HarnessContext.agents.ask: (input: AskInput, scope?: ScopeQuery) => Promise<AskAnswer>
readonly HarnessContext.android: {…}
HarnessContext.android.devices: () => Promise<readonly AndroidDevice[]>
HarnessContext.android.frame: (serial?: string) => Promise<{ frameId: string; height: number; url: string; width: number }>
HarnessContext.android.getAppearance: (serial?: string) => Promise<string>
HarnessContext.android.getFontScale: (serial?: string) => Promise<number>
HarnessContext.android.install: (apkPath: string, serial?: string) => Promise<void>
HarnessContext.android.interact: (action: AndroidAction, serial?: string) => Promise<{ frameId: string; height: number; url: string; width: number }>
HarnessContext.android.key: (key: string, serial?: string) => Promise<void>
HarnessContext.android.launch: (target: string, serial?: string) => Promise<void>
HarnessContext.android.logcat: (lines?: number, tag?: string, serial?: string) => Promise<string>
HarnessContext.android.openUrl: (url: string, serial?: string) => Promise<void>
HarnessContext.android.screenshot: (serial?: string) => Promise<string>
HarnessContext.android.setAppearance: (value: "dark" | "light", serial?: string) => Promise<string>
HarnessContext.android.setFontScale: (scale: number, serial?: string) => Promise<number>
HarnessContext.android.tap: (x: number, y: number, serial?: string) => Promise<void>
HarnessContext.android.terminate: (bundleId: string, serial?: string) => Promise<void>
HarnessContext.android.text: (text: string, serial?: string) => Promise<void>
readonly HarnessContext.browser: {…}
HarnessContext.browser.cdp: (method: string, params?: Record<string, unknown>) => Promise<unknown>
HarnessContext.browser.click: (x: number, y: number, options?: PointerOptions) => Promise<void>
HarnessContext.browser.clickRef: (ref: string, options?: PointerOptions) => Promise<void>
HarnessContext.browser.close: () => Promise<void>
HarnessContext.browser.console: (options?: { capturedOnly?: boolean; limit?: number; onlyErrors?: boolean; pattern?: string }) => Promise<readonly ConsoleEntry[]>
HarnessContext.browser.drag: (from: PointerTarget, to: PointerTarget, options?: MotionOptions) => Promise<Motion>
HarnessContext.browser.emulate: (options?: EmulateOptions) => Promise<EmulateResult>
HarnessContext.browser.evaluate: (expression: string) => Promise<unknown>
HarnessContext.browser.events: (options?: { limit?: number; method?: string }) => Promise<readonly CdpEvent[]>
HarnessContext.browser.fill: (ref: string, value: boolean | string) => Promise<unknown>
HarnessContext.browser.handoff: (reason: string) => Promise<string>
HarnessContext.browser.history: (direction: "back" | "forward" | "reload") => Promise<{ title: string; url: string }>
HarnessContext.browser.hover: (target: PointerTarget) => Promise<void>
HarnessContext.browser.key: (key: readonly string[] | string, count?: number, modifiers?: readonly string[], options?: MotionOptions) => Promise<Motion>
HarnessContext.browser.network: (options?: { limit?: number; requestId?: string; urlPattern?: string }) => Promise<readonly NetworkEntry[] | { base64: boolean; body: string }>
HarnessContext.browser.open: (url: string) => Promise<{ handedOff?: true; title: string; url: string }>
HarnessContext.browser.page: () => Promise<{ title: string; url: string }>
HarnessContext.browser.pdf: (options?: { landscape?: boolean; printBackground?: boolean }) => Promise<string>
HarnessContext.browser.pinch: (target: PointerTarget, options: MotionOptions & { scale: number }) => Promise<Motion>
HarnessContext.browser.press: (target: PointerTarget, options?: MotionOptions) => Promise<Motion>
HarnessContext.browser.readPage: (options?: ReadPageOptions) => Promise<string>
HarnessContext.browser.savePdf: (options?: { landscape?: boolean; name?: string; printBackground?: boolean }) => Promise<{ bytes: number; path: string }>
HarnessContext.browser.screenshot: (options?: ScreenshotOptions) => Promise<string>
HarnessContext.browser.scroll: (deltaX: number, deltaY: number, target?: PointerTarget) => Promise<void>
HarnessContext.browser.sequence: <T>(run: () => Promise<T>) => Promise<T>
HarnessContext.browser.signIn: (username?: string) => Promise<{ filled: readonly string[]; site: string; username: string }>
HarnessContext.browser.smallPicture: (options?: ScreenshotOptions) => Promise<SmallPicture>
HarnessContext.browser.type: (text: string, options?: { ref?: string; submit?: boolean }) => Promise<void>
HarnessContext.browser.upload: (ref: string, files: readonly string[]) => Promise<void>
HarnessContext.browser.waitFor: (options?: WaitOptions) => Promise<boolean>
readonly HarnessContext.commands: {…}
HarnessContext.commands.register: (spec: CommandSpec) => () => void
readonly HarnessContext.computer: ComputerCapability
readonly HarnessContext.context: {…}
HarnessContext.context.register: (spec: ContextSpec) => () => void
readonly HarnessContext.editor: {…}
HarnessContext.editor.applyEdits: (path: string, edits: readonly EditorEdit[]) => Promise<{ hash: string }>
HarnessContext.editor.clearDecorations: (path: string) => Promise<void>
HarnessContext.editor.close: (path: string) => Promise<void>
HarnessContext.editor.decorate: (path: string, decorations: readonly UiDecoration[]) => Promise<void>
HarnessContext.editor.events: () => Promise<readonly EditorEvent[]>
HarnessContext.editor.open: (path: string) => Promise<void>
HarnessContext.effect: (execute: () => () => void, label?: string) => () => void
readonly HarnessContext.forge: {…}
HarnessContext.forge.associatedPullRequest: (scope?: ScopeQuery) => Promise<ForgeAssociatedPullRequest>
HarnessContext.forge.attribute: (args: ForgeAttribute, scope?: ScopeQuery) => Promise<"outside" | ForgeRequester>
HarnessContext.forge.comment: (args: ForgeComment, scope?: ScopeQuery) => Promise<ForgeWriteResult>
HarnessContext.forge.identity: (scope?: ScopeQuery) => Promise<ForgeIdentity>
HarnessContext.forge.publicationAllowed: (scope?: ScopeQuery) => Promise<{ ok: false; reason: string } | { ok: true }>
HarnessContext.forge.publish: (reference: ForgeReference, scope?: ScopeQuery) => Promise<void>
readonly HarnessContext.forge.pullRequest: {…}
HarnessContext.forge.pullRequest.create: (args: ForgeCreate, scope?: ScopeQuery) => Promise<ForgeWriteResult>
HarnessContext.forge.pullRequest.merge: (args: ForgeMerge, scope?: ScopeQuery) => Promise<ForgeWriteResult>
HarnessContext.forge.pullRequest.update: (args: ForgeUpdate, scope?: ScopeQuery) => Promise<ForgeWriteResult>
HarnessContext.forge.push: (args: ForgePush, scope?: ScopeQuery) => Promise<ForgeWriteResult>
HarnessContext.forge.record: (args: ForgeRecordQuery, scope?: ScopeQuery) => Promise<readonly ForgeGitEntry[]>
HarnessContext.forge.repository: (scope?: ScopeQuery) => Promise<null | string>
HarnessContext.forge.review: (args: ForgeReview, scope?: ScopeQuery) => Promise<ForgeWriteResult>
HarnessContext.forge.reviewThreads: (args: ForgeThreadsQuery, scope?: ScopeQuery) => Promise<ForgeReviewThreads>
HarnessContext.forge.seat: (scope?: ScopeQuery) => Promise<ForgeSeat | null>
HarnessContext.forge.settleThread: (args: ForgeThreadSettle, scope?: ScopeQuery) => Promise<ForgeThreadSettled>
readonly HarnessContext.fs: {…}
HarnessContext.fs.exists: (path: string) => Promise<boolean>
HarnessContext.fs.list: (path?: string) => Promise<{ directory: boolean; name: string }[]>
HarnessContext.fs.read: (path: string) => Promise<string>
HarnessContext.fs.write: (path: string, content: Uint8Array<ArrayBufferLike> | string, options?: { readonly folders?: boolean }) => Promise<void>
HarnessContext.get: (name: string) => any
readonly HarnessContext.harness: {…}
readonly HarnessContext.harness.instanceId: string
HarnessContext.harness.log: (level: "debug" | "error" | "info" | "warn", message: string) => void
readonly HarnessContext.harness.workspaceRoot: null | string
readonly HarnessContext.hooks: {…}
HarnessContext.hooks.register: (spec: HookSpec) => () => void
readonly HarnessContext.http: {…}
HarnessContext.http.fetch: (url: string, init?: HttpRequestInit) => Promise<{ body: string; headers: Record<string, string>; status: number }>
HarnessContext.http.json: <T = unknown>(url: string, init?: HttpRequestInit) => Promise<T>
readonly HarnessContext.ios: {…}
HarnessContext.ios.appLog: (...args: [LogQuery, string | undefined?]) => Promise<string>
HarnessContext.ios.boot: (udid: string, options?: { openWindow?: boolean }) => Promise<void>
HarnessContext.ios.booted: (udid?: string) => Promise<SimDevice>
HarnessContext.ios.build: (...args: [BuildQuery, string | undefined?]) => Promise<{ app: null | string; diagnostics: string[]; result: string }>
HarnessContext.ios.crashReports: (...args: [string, string | undefined?, string | undefined?]) => Promise<string | { date: string; exception: string | undefined; frames: string[] | undefined; id: string; thread: string | undefined } | { date: string; exception: string; frames: string[]; id: string; thread: number | undefined }[]>
HarnessContext.ios.devices: () => Promise<readonly SimDevice[]>
HarnessContext.ios.diagnose: () => Promise<IosSetup>
HarnessContext.ios.frame: (udid?: string) => Promise<IosFrame>
HarnessContext.ios.getAppearance: (udid?: string) => Promise<IosAppearance>
HarnessContext.ios.install: (path: string, udid?: string) => Promise<void>
HarnessContext.ios.interact: (action: IosAction, udid?: string) => Promise<IosFrame>
HarnessContext.ios.launch: (bundleId: string, udid?: string) => Promise<void>
HarnessContext.ios.openUrl: (url: string, udid?: string) => Promise<void>
HarnessContext.ios.reserveSize: (...args: [DeviceSize]) => Promise<SimDevice>
HarnessContext.ios.screenshot: (udid?: string) => Promise<string>
HarnessContext.ios.setAppearance: (value: "dark" | "light", udid?: string) => Promise<IosAppearance>
HarnessContext.ios.tap: (x: number, y: number, udid?: string) => Promise<void>
HarnessContext.ios.terminate: (bundleId: string, udid?: string) => Promise<void>
HarnessContext.on: (event: string, listener: (...args: never[]) => void) => () => void
readonly HarnessContext.pictures: PictureEngine
HarnessContext.plugin: (plugin: any, config?: unknown) => unknown
HarnessContext.provide: (name: string, value?: any) => () => void
readonly HarnessContext.servers: {…}
HarnessContext.servers.manage: (request: ServerRequest, scope: ScopeQuery) => Promise<unknown>
readonly HarnessContext.shell: {…}
HarnessContext.shell.run: (command: string, args?: readonly string[], options?: { cwd?: string; timeoutMs?: number }) => Promise<ShellResult>
readonly HarnessContext.team: {…}
HarnessContext.team.addIntent: (args: { readonly dependsOn?: readonly number[]; readonly detail?: string; readonly files?: readonly string[]; readonly title: string }, scope?: ScopeQuery) => Promise<string>
HarnessContext.team.awaitMember: (options: { readonly blockMs?: number; readonly cycle?: number; readonly member: string }, scope?: ScopeQuery) => Promise<string>
HarnessContext.team.awaitWork: (options: { readonly blockMs?: number; readonly cycle?: number }, scope?: ScopeQuery) => Promise<string>
HarnessContext.team.board: (scope?: ScopeQuery) => Promise<string>
HarnessContext.team.claim: (intent: number, scope?: ScopeQuery, files?: readonly string[]) => Promise<string>
HarnessContext.team.claimNext: (scope?: ScopeQuery, files?: readonly string[]) => Promise<string>
HarnessContext.team.commitWork: (intent: number, message: string, scope?: ScopeQuery) => Promise<string>
HarnessContext.team.complete: (intent: number, args: { readonly handoff?: string; readonly note?: string; readonly outcome?: string; readonly split?: readonly (readonly string[])[] }, scope?: ScopeQuery) => Promise<string>
HarnessContext.team.conflicts: (paths: readonly string[], scope?: ScopeQuery) => Promise<string>
HarnessContext.team.decideFinding: (input: DecideFindingInput, scope?: ScopeQuery) => Promise<FindingView>
HarnessContext.team.handoff: (intent: number, scope?: ScopeQuery) => Promise<string>
HarnessContext.team.listFindings: (input: FindingReadInput, scope?: ScopeQuery) => Promise<readonly FindingSeatRow[]>
HarnessContext.team.notify: (input: PersonNoticeInput, scope?: ScopeQuery) => Promise<string>
HarnessContext.team.raiseFinding: (input: RaiseFindingInput, scope?: ScopeQuery) => Promise<FindingView>
HarnessContext.team.recordReview: (input: ReviewInput, scope?: ScopeQuery) => Promise<EvidenceRecord>
HarnessContext.team.release: (intent: number, args: { readonly blocked?: boolean; readonly forPerson?: boolean; readonly reason?: string }, scope?: ScopeQuery) => Promise<string>
HarnessContext.team.repairFinding: (input: RepairFindingInput, scope?: ScopeQuery) => Promise<FindingView>
HarnessContext.team.reviewCandidates: (intent: number, scope?: ScopeQuery) => Promise<readonly ReviewCandidate[]>
HarnessContext.team.runCheck: (intent: number, args: { readonly commit?: string; readonly name?: string }, scope?: ScopeQuery) => Promise<string>
HarnessContext.team.send: (args: { readonly text: string; readonly to: string; readonly wake?: boolean }, scope?: ScopeQuery) => Promise<string>
HarnessContext.team.status: (scope?: ScopeQuery) => Promise<string>
readonly HarnessContext.tools: {…}
HarnessContext.tools.register: (spec: ToolSpec) => () => void
readonly HarnessContext.ui: {…}
readonly HarnessContext.ui.blocks: PanelBlocks
HarnessContext.ui.register: (spec: UiSpec) => () => void
readonly HarnessContext.workspace: {…}
readonly HarnessContext.workspace.branch: null | string
readonly HarnessContext.workspace.root: null | string
HarnessPlugin: interface
readonly HarnessPlugin.config?: Readonly<Record<string, unknown>>
readonly HarnessPlugin.manifest: PluginManifest
readonly HarnessPlugin.plugin: any
HarnessPluginModule: interface<Config = Record<string, unknown>>
HarnessPluginModule.apply: (ctx: HarnessContext, config: Config) => Promise<void> | void
readonly HarnessPluginModule.inject?: readonly string[]
readonly HarnessPluginModule.name: string
readonly HarnessPluginModule.provide?: readonly string[] | string
HookEvent: type = "postToolUse" | "postTurn" | "preToolUse" | "preTurn"
HookHandler: type = (invocation: HookInvocation) => HookVerdictLike | Promise<HookVerdictLike>
HookInvocation: interface
readonly HookInvocation.arguments?: unknown
readonly HookInvocation.event: HookEvent
readonly HookInvocation.result?: ToolResult
readonly HookInvocation.scope: ScopeQuery
readonly HookInvocation.toolName?: string
HookSpec: interface
readonly HookSpec.event: HookEvent
HookSpec.handle: HookHandler
readonly HookSpec.match?: readonly string[]
readonly HookSpec.priority?: number
readonly HookSpec.scope?: CapabilityScope
readonly HookSpec.timeoutMs?: number
HookVerdictLike: type = void | { decision: "allow" } | { decision: "ask"; reason: string } | { decision: "deny"; reason: string }
HttpAuth: interface
readonly HttpAuth.scopes?: readonly string[]
readonly HttpAuth.secret: string
HttpRequestInit: interface
readonly HttpRequestInit.auth?: HttpAuth
readonly HttpRequestInit.body?: string
readonly HttpRequestInit.headers?: Readonly<Record<string, string>>
readonly HttpRequestInit.method?: string
readonly HttpRequestInit.timeoutMs?: number
IntakeObservation: interface
readonly IntakeObservation.firing: string
readonly IntakeObservation.goal: string
readonly IntakeObservation.part: "ci" | "pr"
IosAction: type = { angleDegrees: number; center: PixelPoint; durationMs: number; frameId?: string; kind: "rotateGesture"; radius: number } | { button: "home" | "lock" | "side"; durationMs: number; kind: "button" } | { center: PixelPoint; durationMs: number; endDistance: number; frameId?: string; kind: "pinch"; startDistance: number } | { count: number; key: IosKey; kind: "key" } | { durationMs: number; frameId?: string; from: PixelPoint; kind: "swipe"; to: PixelPoint } | { durationMs: number; frameId?: string; kind: "longPress"; x: number; y: number } | { frameId: string; intervalMs: number; kind: "tapSequence"; points: readonly PixelPoint[] } | { frameId?: string; kind: "drag"; path: readonly TimedPoint[] } | { frameId?: string; kind: "tap"; x: number; y: number } | { kind: "keyboard"; visible: boolean } | { kind: "rotateDevice"; orientation: IosOrientation } | { kind: "text"; text: string }
IosAppearance: type = "dark" | "light" | "unknown" | "unsupported"
IosFrame: interface
readonly IosFrame.frameId: string
readonly IosFrame.height: number
readonly IosFrame.inputMethod?: string
readonly IosFrame.mimeType: "image/png"
readonly IosFrame.rotation?: 0 | 1 | 2 | 3
readonly IosFrame.udid: string
readonly IosFrame.url: string
readonly IosFrame.width: number
IosKey: type = "delete" | "down" | "left" | "return" | "right" | "selectAll" | "undo" | "up"
IosOrientation: type = "landscapeLeft" | "landscapeRight" | "portrait" | "portraitUpsideDown"
IosSetup: interface
readonly IosSetup.available: boolean
readonly IosSetup.code: "developerDirectory" | "firstLaunch" | "license" | "platformMissing" | "ready" | "runtimeMissing" | "serviceUnavailable" | "unsupportedHost" | "xcodeMissing"
readonly IosSetup.developerDirectory?: string
readonly IosSetup.message: string
readonly IosSetup.xcodeVersion?: string
LogQuery: interface
LogQuery.bundleId: string
LogQuery.filter?: string
LogQuery.level?: "debug" | "default" | "error" | "fault" | "info"
LogQuery.lines?: number
LogQuery.process?: string
LogQuery.since?: string
Motion: interface
readonly Motion.frames: (SmallPicture & { elapsedMs: number })[]
readonly Motion.requested: number
MotionOptions: interface
readonly MotionOptions.durationMs?: number
readonly MotionOptions.frames?: number
readonly MotionOptions.holdMs?: number
readonly MotionOptions.intervalMs?: number
readonly MotionOptions.touch?: boolean
NetworkEntry: interface
readonly NetworkEntry.bytes?: number
readonly NetworkEntry.error?: string
readonly NetworkEntry.method: string
readonly NetworkEntry.mimeType?: string
readonly NetworkEntry.requestId: string
readonly NetworkEntry.resourceType?: string
readonly NetworkEntry.status?: number
readonly NetworkEntry.statusText?: string
readonly NetworkEntry.url: string
PanelBlock: interface
readonly PanelBlock.type: string
readonly PanelBlock[string]: unknown
PanelBlocks: interface
PanelBlocks.actions: (buttons: readonly PanelButton[]) => PanelBlock
PanelBlocks.chart: (chart: PanelChart) => PanelBlock
PanelBlocks.keyValue: (entries: Readonly<Record<string, number | string>> | readonly { readonly label: string; readonly value: number | string }[]) => PanelBlock
PanelBlocks.list: (items: readonly (PanelListItem | string)[]) => PanelBlock
PanelBlocks.markdown: (text: string) => PanelBlock
PanelBlocks.media: (media: PanelMedia) => PanelBlock
PanelBlocks.progress: (progress: PanelProgress) => PanelBlock
PanelBlocks.table: (table: PanelTable) => PanelBlock
PanelButton: interface
readonly PanelButton.argument?: string
readonly PanelButton.command: string
readonly PanelButton.label: string
PanelChart: interface
readonly PanelChart.kind: "bar" | "line"
readonly PanelChart.label: string
readonly PanelChart.points: readonly (number | { readonly label?: string; readonly value: number })[]
readonly PanelChart.value?: string
PanelListItem: interface
readonly PanelListItem.done?: boolean
readonly PanelListItem.hint?: string
readonly PanelListItem.label: string
PanelMedia: interface
readonly PanelMedia.alt?: string
readonly PanelMedia.artifact: string
readonly PanelMedia.caption?: string
readonly PanelMedia.kind?: "image" | "video"
PanelProgress: interface
readonly PanelProgress.fraction: null | number
readonly PanelProgress.label: string
readonly PanelProgress.value?: string
PanelTable: interface
readonly PanelTable.caption?: string
readonly PanelTable.columns: readonly (PanelTableColumn | string)[]
readonly PanelTable.rows: readonly (Readonly<Record<string, number | string>> | readonly (number | string)[])[]
PanelTableColumn: interface
readonly PanelTableColumn.align?: "end" | "start"
readonly PanelTableColumn.key: string
readonly PanelTableColumn.label: string
PersonNoticeInput: interface
readonly PersonNoticeInput.body?: string
readonly PersonNoticeInput.task?: string
readonly PersonNoticeInput.title: string
readonly PersonNoticeInput.where: PersonNoticeWhere
PersonNoticeWhere: type = "composer" | "inbox"
PictureEngine: interface
PictureEngine.compare: (input: Comparison, scope: ScopeQuery) => Promise<SavedPicture & { url: string }>
PictureEngine.report: (input: PlayInput, errors: string[], scope: ScopeQuery) => Promise<PlayReport>
PictureEngine.save: (url: string, name: string, scope: ScopeQuery) => Promise<SavedPicture>
PixelPoint: type = {…}
PixelPoint.x: number
PixelPoint.y: number
PlayInput: interface
readonly PlayInput.confidence: "sure" | "unsure"
readonly PlayInput.pictures: readonly string[]
readonly PlayInput.steps: string
readonly PlayInput.title: string
readonly PlayInput.where: string
PlayReport: interface
readonly PlayReport.at: number
readonly PlayReport.commit: null | string
readonly PlayReport.confidence: "sure" | "unsure"
readonly PlayReport.consoleErrors: readonly string[]
readonly PlayReport.id: string
readonly PlayReport.kind: "play"
readonly PlayReport.pictures: readonly string[]
readonly PlayReport.steps: string
readonly PlayReport.tester: string
readonly PlayReport.title: string
readonly PlayReport.turn: string
readonly PlayReport.where: string
PluginActionDeclaration: interface
readonly PluginActionDeclaration.audience?: "private" | "public"
readonly PluginActionDeclaration.default?: "act" | "ask" | "observe" | "off"
readonly PluginActionDeclaration.fromNowOn?: boolean
readonly PluginActionDeclaration.id: string
readonly PluginActionDeclaration.sentence: string
readonly PluginActionDeclaration.undoable: boolean
PluginAppManifest: interface
readonly PluginAppManifest.entry: string
readonly PluginAppManifest.icon?: string
PluginManifest: interface
readonly PluginManifest.actions?: readonly PluginActionDeclaration[]
readonly PluginManifest.app?: PluginAppManifest
readonly PluginManifest.configSchema?: Readonly<Record<string, unknown>>
readonly PluginManifest.description?: string
readonly PluginManifest.engines?: {…}
readonly PluginManifest.engines.harnessdesk: string
readonly PluginManifest.id: string
readonly PluginManifest.name: string
readonly PluginManifest.offers?: readonly string[]
readonly PluginManifest.permissions?: {…}
readonly PluginManifest.permissions.agents?: {…}
readonly PluginManifest.permissions.agents.invoke: boolean
readonly PluginManifest.permissions.android?: boolean
readonly PluginManifest.permissions.app?: boolean
readonly PluginManifest.permissions.appCommands?: readonly string[]
readonly PluginManifest.permissions.browser?: boolean
readonly PluginManifest.permissions.calls?: readonly string[]
readonly PluginManifest.permissions.computer?: boolean
readonly PluginManifest.permissions.editor?: boolean
readonly PluginManifest.permissions.forge?: boolean | { readonly publish?: boolean; readonly write?: boolean }
readonly PluginManifest.permissions.ios?: boolean
readonly PluginManifest.permissions.network?: {…}
readonly PluginManifest.permissions.network.hosts: readonly string[]
readonly PluginManifest.permissions.secrets?: readonly (PluginSecretDeclaration | string)[]
readonly PluginManifest.permissions.shell?: PluginProgramGrant | boolean
readonly PluginManifest.permissions.storage?: boolean
readonly PluginManifest.permissions.team?: boolean
readonly PluginManifest.permissions.ui?: {…}
readonly PluginManifest.permissions.ui.contribute: boolean
readonly PluginManifest.permissions.ui.phone?: boolean
readonly PluginManifest.permissions.workspace?: {…}
readonly PluginManifest.permissions.workspace.read: boolean
readonly PluginManifest.permissions.workspace.write: boolean
readonly PluginManifest.proposedApi?: readonly string[]
readonly PluginManifest.requires?: PluginRequirements
readonly PluginManifest.source?: PluginSource
readonly PluginManifest.toolsDescription?: string
readonly PluginManifest.version?: string
PluginManifestFile: interface
readonly PluginManifestFile.actions?: readonly PluginActionDeclaration[]
readonly PluginManifestFile.app?: {…}
readonly PluginManifestFile.app.entry: string
readonly PluginManifestFile.app.icon?: string
readonly PluginManifestFile.configSchema?: Readonly<Record<string, unknown>>
readonly PluginManifestFile.description?: string
readonly PluginManifestFile.engines?: {…}
readonly PluginManifestFile.engines.harnessdesk?: null | string
readonly PluginManifestFile.id: string
readonly PluginManifestFile.main?: string
readonly PluginManifestFile.name?: string
readonly PluginManifestFile.offers?: readonly string[]
readonly PluginManifestFile.permissions?: PluginManifestPermissions
readonly PluginManifestFile.proposedApi?: readonly string[]
readonly PluginManifestFile.requires?: {…}
readonly PluginManifestFile.requires.os?: readonly string[]
readonly PluginManifestFile.requires.programs?: readonly string[]
readonly PluginManifestFile.toolsDescription?: string
readonly PluginManifestFile.version?: string
PluginManifestPermissions: interface
readonly PluginManifestPermissions.agents?: {…}
readonly PluginManifestPermissions.agents.invoke?: boolean
readonly PluginManifestPermissions.android?: boolean
readonly PluginManifestPermissions.app?: boolean
readonly PluginManifestPermissions.appCommands?: readonly string[]
readonly PluginManifestPermissions.browser?: boolean
readonly PluginManifestPermissions.calls?: readonly string[]
readonly PluginManifestPermissions.computer?: boolean
readonly PluginManifestPermissions.editor?: boolean
readonly PluginManifestPermissions.forge?: boolean | { readonly publish?: boolean; readonly write?: boolean }
readonly PluginManifestPermissions.ios?: boolean
readonly PluginManifestPermissions.network?: {…}
readonly PluginManifestPermissions.network.hosts?: readonly string[]
readonly PluginManifestPermissions.secrets?: readonly (PluginManifestSecret | string)[]
readonly PluginManifestPermissions.shell?: boolean | { readonly env?: readonly string[]; readonly programs: readonly string[] }
readonly PluginManifestPermissions.storage?: boolean
readonly PluginManifestPermissions.team?: boolean
readonly PluginManifestPermissions.ui?: {…}
readonly PluginManifestPermissions.ui.contribute?: boolean
readonly PluginManifestPermissions.ui.phone?: boolean
readonly PluginManifestPermissions.workspace?: {…}
readonly PluginManifestPermissions.workspace.read?: boolean
readonly PluginManifestPermissions.workspace.write?: boolean
PluginManifestSecret: interface
readonly PluginManifestSecret.header?: string
readonly PluginManifestSecret.hosts?: readonly string[]
readonly PluginManifestSecret.kind: "asc-jwt" | "basic" | "bearer" | "google-service-account"
readonly PluginManifestSecret.label?: string
readonly PluginManifestSecret.name: string
readonly PluginManifestSecret.query?: string
readonly PluginManifestSecret.read?: boolean
PluginProgramGrant: interface
readonly PluginProgramGrant.env?: readonly string[]
readonly PluginProgramGrant.programs: readonly string[]
PluginRequirements: interface
readonly PluginRequirements.os?: readonly ("linux" | "macos" | "windows")[]
readonly PluginRequirements.programs?: readonly string[]
PluginSecretDeclaration: interface
readonly PluginSecretDeclaration.header?: string
readonly PluginSecretDeclaration.hosts?: readonly string[]
readonly PluginSecretDeclaration.kind: "asc-jwt" | "basic" | "bearer" | "google-service-account"
readonly PluginSecretDeclaration.label: string
readonly PluginSecretDeclaration.name: string
readonly PluginSecretDeclaration.query?: string
readonly PluginSecretDeclaration.read?: true
PluginSource: type = { readonly commit: string; readonly directory?: string; readonly kind: "git"; readonly ref: string; readonly url: string } | { readonly integrity?: string; readonly kind: "npm"; readonly specifier: string; readonly version?: string } | { readonly kind: "builtin" } | { readonly kind: "local"; readonly path: string }
PointerOptions: interface
readonly PointerOptions.button?: "left" | "middle" | "right"
readonly PointerOptions.count?: number
readonly PointerOptions.modifiers?: readonly string[]
PointerTarget: type = { readonly ref: string } | { readonly x: number; readonly y: number }
RaiseFindingInput: interface
readonly RaiseFindingInput.anchor?: FindingAnchor
readonly RaiseFindingInput.blocking: boolean
readonly RaiseFindingInput.body: string
readonly RaiseFindingInput.candidate: string
readonly RaiseFindingInput.category: FindingCategory
readonly RaiseFindingInput.intent: number
readonly RaiseFindingInput.related?: string
readonly RaiseFindingInput.request: string
readonly RaiseFindingInput.title: string
ReadPageOptions: interface
readonly ReadPageOptions.filter?: "all" | "interactive"
readonly ReadPageOptions.format?: "text" | "tree"
readonly ReadPageOptions.maxChars?: number
readonly ReadPageOptions.query?: string
RepairFindingInput: interface
readonly RepairFindingInput.expected: number
readonly RepairFindingInput.finding: string
readonly RepairFindingInput.intent: number
readonly RepairFindingInput.note: string
readonly RepairFindingInput.request: string
Restored: interface
readonly Restored.at: number
ReviewCandidate: interface
readonly ReviewCandidate.at: string
readonly ReviewCandidate.branch: null | string
readonly ReviewCandidate.card: number
readonly ReviewCandidate.evidence: readonly string[]
readonly ReviewCandidate.holder?: string
readonly ReviewCandidate.id: string
readonly ReviewCandidate.landed?: FlowLanded
readonly ReviewCandidate.outcomes?: readonly string[]
readonly ReviewCandidate.recommended?: true
readonly ReviewCandidate.reviewTarget?: ReviewTargetBinding
readonly ReviewCandidate.unchanged?: true
readonly ReviewCandidate.unreviewed?: {…}
readonly ReviewCandidate.unreviewed.approved: string
ReviewInput: interface
readonly ReviewInput.against?: readonly string[]
readonly ReviewInput.candidate: string
readonly ReviewInput.intent: number
readonly ReviewInput.verdict: string
ReviewTargetBinding: interface
readonly ReviewTargetBinding.baseRef: string
readonly ReviewTargetBinding.baseTip: string
readonly ReviewTargetBinding.head: string
readonly ReviewTargetBinding.number: number
readonly ReviewTargetBinding.repository: string
RuntimeId: type = string & { readonly [brand]: "RuntimeId" }
SavedPicture: interface
readonly SavedPicture.id: string
readonly SavedPicture.name: string
readonly SavedPicture.path: string
ScopeQuery: interface
readonly ScopeQuery.enterCheckout?: boolean
readonly ScopeQuery.noPlace?: string
readonly ScopeQuery.runtime?: RuntimeId
readonly ScopeQuery.sessionId?: SessionId
readonly ScopeQuery.turnId?: TurnId
readonly ScopeQuery.workspaceRoot?: string
ScreenshotOptions: interface
readonly ScreenshotOptions.fullPage?: boolean
readonly ScreenshotOptions.ref?: string
ServerRequest: type = { action: "list" } | { action: "logs"; errorsOnly?: boolean; lines?: number; name?: string; search?: string } | { action: "start"; command?: string; name?: string; readyPattern?: string; timeoutMs?: number } | { action: "stop"; name?: string }
SessionId: type = string & { readonly [brand]: "SessionId" }
ShellResult: interface
readonly ShellResult.exitCode: number
readonly ShellResult.stderr: string
readonly ShellResult.stdout: string
SimDevice: interface
readonly SimDevice.name: string
readonly SimDevice.runtime: string
readonly SimDevice.state: string
readonly SimDevice.udid: string
SmallPicture: interface
readonly SmallPicture.factor: number
readonly SmallPicture.url: string
TimedPoint: type = {…}
TimedPoint.tMs: number
TimedPoint.x: number
TimedPoint.y: number
ToolConsent: interface
readonly ToolConsent.action: null | string
readonly ToolConsent.details: readonly ConsentDetail[]
readonly ToolConsent.mode: "act" | "observe"
readonly ToolConsent.sentence: string
ToolResult: type = { readonly content: readonly ToolResultPart[]; readonly ok: true } | { readonly error: string; readonly ok: false }
ToolResultPart: type = { readonly mimeType?: string; readonly type: "image"; readonly url: string } | { readonly text: string; readonly type: "text" }
ToolSpec: interface
readonly ToolSpec.action?: string
readonly ToolSpec.description: string
ToolSpec.execute: (args: never, scope: ScopeQuery, consent?: ToolConsent) => unknown
readonly ToolSpec.inputSchema: Readonly<Record<string, unknown>>
readonly ToolSpec.name: string
readonly ToolSpec.namespace?: string
readonly ToolSpec.requiresApproval?: boolean
readonly ToolSpec.scope?: CapabilityScope
readonly ToolSpec.title?: string
TurnId: type = string & { readonly [brand]: "TurnId" }
UiDecoration: interface
readonly UiDecoration.fromLine: number
readonly UiDecoration.message?: string
readonly UiDecoration.severity: "error" | "hint" | "info" | "warning"
readonly UiDecoration.toLine?: number
UiDock: type = "bottom" | "right" | "sidebar"
UiSlot: type = "composer.action" | "composer.row" | "conversation.hero" | "conversation.item" | "details.tab" | "session.header" | "settings.section" | "sidebar.header" | "sidebar.panel" | "status.bar"
UiSpec: interface
readonly UiSpec.card?: string
readonly UiSpec.component: string
readonly UiSpec.data?: unknown
readonly UiSpec.icon?: string
readonly UiSpec.label: string
readonly UiSpec.mounts?: readonly UiDock[]
readonly UiSpec.order?: number
readonly UiSpec.scope?: CapabilityScope
readonly UiSpec.slot: UiSlot
readonly UiSpec.surfaces?: readonly UiSurface[]
UiSurface: type = "desk" | "phone"
WaitOptions: interface
readonly WaitOptions.gone?: string
readonly WaitOptions.ms?: number
readonly WaitOptions.selector?: string
readonly WaitOptions.text?: string
readonly WaitOptions.timeoutMs?: number
```

## Proposed

Members a plugin gets only by naming them in its manifest's `proposedApi`. They are outside the version: any release may change or withdraw them.

```text
AppApi: interface
AppApi.onMessage: (method: string, handler: AppHandler) => () => void
AppApi.post: (name: string, data?: unknown) => Promise<number>
AppCall: interface
readonly AppCall.signal: AbortSignal
AppHandler: type = (params: AppJson, call: AppCall) => unknown
AppJson: type = boolean | null | number | readonly AppJson[] | string | { readonly [key: string]: AppJson }
ArtifactFacts: interface
readonly ArtifactFacts.build?: string
readonly ArtifactFacts.commit?: string
readonly ArtifactFacts.createdAt: number
readonly ArtifactFacts.id: string
readonly ArtifactFacts.job?: string
readonly ArtifactFacts.kind: ArtifactKind
readonly ArtifactFacts.mimeType: string
readonly ArtifactFacts.name: string
readonly ArtifactFacts.plugin: string
readonly ArtifactFacts.project?: string
readonly ArtifactFacts.reference: string
readonly ArtifactFacts.retention: ArtifactRetention
readonly ArtifactFacts.sha256: string
readonly ArtifactFacts.size: number
ArtifactKind: type = "archive" | "audio" | "document" | "image" | "other" | "video"
ArtifactPutSpec: interface
readonly ArtifactPutSpec.build?: string
readonly ArtifactPutSpec.bytes?: Uint8Array<ArrayBufferLike>
readonly ArtifactPutSpec.kind?: ArtifactKind
readonly ArtifactPutSpec.mimeType?: string
readonly ArtifactPutSpec.name: string
readonly ArtifactPutSpec.path?: string
readonly ArtifactPutSpec.retention?: ArtifactRetention
ArtifactRange: interface
readonly ArtifactRange.length?: number
readonly ArtifactRange.offset?: number
ArtifactRetention: type = { readonly days: number } | { readonly keep: number }
ArtifactsApi: interface
ArtifactsApi.list: (filter?: { readonly job?: string; readonly kind?: ArtifactKind }) => Promise<readonly ArtifactFacts[]>
ArtifactsApi.open: (reference: string, range?: ArtifactRange) => Promise<Uint8Array<ArrayBufferLike>>
ArtifactsApi.put: (spec: ArtifactPutSpec) => Promise<ArtifactFacts>
BinaryApi: interface
BinaryApi.fetch: (url: string, init?: BinaryRequestInit) => Promise<BinaryResponse>
BinaryRequestInit: interface
readonly BinaryRequestInit.auth?: HttpAuth
readonly BinaryRequestInit.body?: Uint8Array<ArrayBufferLike> | string
readonly BinaryRequestInit.headers?: Readonly<Record<string, string>>
readonly BinaryRequestInit.maxBytes?: number
readonly BinaryRequestInit.method?: string
readonly BinaryRequestInit.timeoutMs?: number
BinaryResponse: interface
readonly BinaryResponse.bytes: Uint8Array<ArrayBufferLike>
readonly BinaryResponse.headers: Readonly<Record<string, string>>
readonly BinaryResponse.status: number
ConfigApi: interface
ConfigApi.get: () => Promise<Readonly<Record<string, unknown>>>
ConsentAnsweredBy: type = "deadline" | "host" | "person" | "policy"
ConsentApi: interface
ConsentApi.request: (input: ConsentRequest) => Promise<ConsentResponse>
ConsentApi.use: (token: string, spend: ConsentSpendRequest) => Promise<boolean>
ConsentRequest: interface
readonly ConsentRequest.action: string
readonly ConsentRequest.deadline?: number | string
readonly ConsentRequest.details?: Readonly<Record<string, boolean | number | string>>
ConsentResponse: interface
readonly ConsentResponse.answer: ConsentVerdict
readonly ConsentResponse.mode: "act" | "ask" | "observe" | "off"
readonly ConsentResponse.reason?: string
readonly ConsentResponse.token?: string
ConsentSpendRequest: interface
readonly ConsentSpendRequest.action: string
readonly ConsentSpendRequest.details?: Readonly<Record<string, boolean | number | string>>
ConsentVerdict: type = "no" | "observe" | "yes"
FileRange: interface
readonly FileRange.length?: number
readonly FileRange.offset?: number
FilesApi: interface
FilesApi.mkdir: (path: string) => Promise<void>
FilesApi.read: (path: string, range?: FileRange) => Promise<Uint8Array<ArrayBufferLike>>
FlowStepIdentity: interface
readonly FlowStepIdentity.card: number
readonly FlowStepIdentity.kind: "consent" | "job"
readonly FlowStepIdentity.operation: string
readonly FlowStepIdentity.role: string
readonly FlowStepIdentity.run: string
FlowsApi: interface
FlowsApi.define: (id: string, spec: { readonly source: string }) => () => void
readonly HarnessContext.app: AppApi
readonly HarnessContext.artifacts: ArtifactsApi
readonly HarnessContext.binary: BinaryApi
readonly HarnessContext.config: ConfigApi
readonly HarnessContext.consent: ConsentApi
readonly HarnessContext.files: FilesApi
readonly HarnessContext.flows: FlowsApi
readonly HarnessContext.jobs: JobsApi
readonly HarnessContext.notify: NotifyApi
readonly HarnessContext.plugins: PluginsApi
readonly HarnessContext.programs: ProgramsApi
readonly HarnessContext.runRecord: RunRecordApi
readonly HarnessContext.secrets: SecretsApi
readonly HarnessContext.store: StoreApi
JobHandle: interface
readonly JobHandle.artifacts: {…}
JobHandle.artifacts.put: (spec: ArtifactPutSpec) => Promise<ArtifactFacts>
readonly JobHandle.id: string
JobHandle.log: (line: string) => void
JobHandle.progress: (fraction: null | number, message?: string) => void
readonly JobHandle.project: null | string
readonly JobHandle.signal: AbortSignal
readonly JobHandle.workDir: string
JobKindSpec: interface
readonly JobKindSpec.description?: string
readonly JobKindSpec.flowAction?: string
readonly JobKindSpec.inputSchema?: Readonly<Record<string, unknown>>
JobKindSpec.run: (input: Record<string, unknown>, job: JobHandle) => unknown
readonly JobKindSpec.title: string
readonly JobKindSpec.waitMs?: number
JobsApi: interface
JobsApi.define: (kind: string, spec: JobKindSpec) => () => void
JobsApi.list: () => Promise<readonly PluginJob[]>
JobsApi.start: (kind: string, input?: Record<string, unknown>) => Promise<PluginJob>
JobsApi.status: (jobId: string) => Promise<PluginJobStatus>
JobsApi.stop: (jobId: string) => Promise<boolean>
NotifyApi: type = (note: PluginNote) => Promise<PluginNoteResult>
PluginCallStatus: interface
readonly PluginCallStatus.installed: boolean
readonly PluginCallStatus.on: boolean
PluginJob: interface
readonly PluginJob.artifacts: readonly string[]
readonly PluginJob.conversation?: {…}
readonly PluginJob.conversation.runtime: string
readonly PluginJob.conversation.sessionId: string
readonly PluginJob.createdAt: number
readonly PluginJob.endedAt?: number
readonly PluginJob.error?: string
readonly PluginJob.flow?: FlowStepIdentity
readonly PluginJob.id: string
readonly PluginJob.kind: string
readonly PluginJob.plugin: string
readonly PluginJob.progress?: PluginJobProgress
readonly PluginJob.project?: string
readonly PluginJob.result?: unknown
readonly PluginJob.startedAt?: number
readonly PluginJob.startedBy: PluginJobStarter
readonly PluginJob.state: PluginJobState
readonly PluginJob.title: string
PluginJobProgress: interface
readonly PluginJobProgress.fraction: null | number
readonly PluginJobProgress.message?: string
PluginJobStarter: type = "agent" | "flow" | "person" | "plugin"
PluginJobState: type = "cancelled" | "failed" | "interrupted" | "queued" | "running" | "succeeded"
PluginJobStatus: interface
readonly PluginJobStatus.artifacts: readonly ArtifactFacts[]
readonly PluginJobStatus.job: PluginJob
readonly PluginJobStatus.log: string
readonly PluginJobStatus.logTruncated: boolean
PluginNote: interface
readonly PluginNote.card?: string
readonly PluginNote.title: string
PluginNoteResult: interface
readonly PluginNoteResult.status: "folded" | "sent"
PluginSecretDescription: interface
readonly PluginSecretDescription.owner?: PluginSecretOwner
readonly PluginSecretDescription.ownerName?: string
readonly PluginSecretDescription.role?: string
readonly PluginSecretDescription.set: boolean
PluginSecretOwner: type = "lead" | "person"
PluginSecretValue: type = { readonly issuerId: string; readonly keyId: string; readonly kind: "asc-jwt"; readonly privateKey: string } | { readonly kind: "basic"; readonly password: string; readonly username: string } | { readonly kind: "bearer"; readonly token: string } | { readonly kind: "google-service-account"; readonly serviceAccount: string }
PluginsApi: interface
PluginsApi.call: (plugin: string, tool: string, args?: unknown) => Promise<ToolResult>
PluginsApi.caller: () => null | { readonly plugin: string }
PluginsApi.status: (plugin: string) => Promise<PluginCallStatus>
ProgramRunOptions: interface
readonly ProgramRunOptions.cwd?: string
readonly ProgramRunOptions.env?: Readonly<Record<string, string>>
readonly ProgramRunOptions.onOutput?: (text: string, stream: ProgramStream) => void
readonly ProgramRunOptions.timeoutMs?: number
ProgramStream: type = "stderr" | "stdout"
ProgramsApi: interface
ProgramsApi.run: (command: string, args?: readonly string[], options?: ProgramRunOptions) => Promise<ShellResult>
RunRecordApi: interface
RunRecordApi.read: (query?: RunRecordQuery) => Promise<RunRecordView>
RunRecordChange: type = "add" | "delete" | "move" | "update"
RunRecordConsent: interface
readonly RunRecordConsent.action: null | string
readonly RunRecordConsent.answer: "no" | "observe" | "spent" | "withdrawn" | "yes"
readonly RunRecordConsent.at: number
readonly RunRecordConsent.by: ConsentAnsweredBy
readonly RunRecordConsent.conversation?: {…}
readonly RunRecordConsent.conversation.runtime: string
readonly RunRecordConsent.conversation.sessionId: string
readonly RunRecordConsent.kind: "consent"
readonly RunRecordConsent.mode: "act" | "ask" | "observe" | "off"
readonly RunRecordConsent.plugin: string
readonly RunRecordConsent.reason?: string
readonly RunRecordConsent.sentence: string
RunRecordDelivered: interface
readonly RunRecordDelivered.at: number
readonly RunRecordDelivered.commit: null | string
readonly RunRecordDelivered.files: readonly RunRecordFile[]
readonly RunRecordDelivered.kind: "delivered"
readonly RunRecordDelivered.turn: RunRecordTurnRef
RunRecordEntry: type = RunRecordConsent | RunRecordDelivered | RunRecordJob | RunRecordPublication | RunRecordTurn
RunRecordFile: interface
readonly RunRecordFile.artifact: string
readonly RunRecordFile.path: string
readonly RunRecordFile.sha256: string
readonly RunRecordFile.size: number
RunRecordJob: interface
readonly RunRecordJob.artifacts: readonly string[]
readonly RunRecordJob.at: number
readonly RunRecordJob.commit: null | string
readonly RunRecordJob.conversation?: {…}
readonly RunRecordJob.conversation.runtime: string
readonly RunRecordJob.conversation.sessionId: string
readonly RunRecordJob.error?: string
readonly RunRecordJob.job: string
readonly RunRecordJob.jobKind: string
readonly RunRecordJob.kind: "job"
readonly RunRecordJob.plugin: string
readonly RunRecordJob.startedAt?: number
readonly RunRecordJob.startedBy: PluginJobStarter
readonly RunRecordJob.state: PluginJobState
readonly RunRecordJob.title: string
RunRecordPublication: interface
readonly RunRecordPublication.approval: null | { readonly at?: number; readonly by: "ceiling" | "person" | "standing" | "steered" }
readonly RunRecordPublication.at: number
readonly RunRecordPublication.branch?: string
readonly RunRecordPublication.by: "lead-goal" | "person" | "session"
readonly RunRecordPublication.conversation?: {…}
readonly RunRecordPublication.conversation.runtime: string
readonly RunRecordPublication.conversation.sessionId: string
readonly RunRecordPublication.kind: "publication"
readonly RunRecordPublication.number?: number
readonly RunRecordPublication.op: string
readonly RunRecordPublication.outcome: "observed-merged" | "ok" | "unknown"
readonly RunRecordPublication.repository: string
readonly RunRecordPublication.sha?: string
RunRecordQuery: interface
readonly RunRecordQuery.before?: number
readonly RunRecordQuery.kinds?: readonly ("consent" | "delivered" | "job" | "publication" | "turn")[]
readonly RunRecordQuery.limit?: number
readonly RunRecordQuery.sessionId?: string
readonly RunRecordQuery.turnId?: string
RunRecordTurn: interface
readonly RunRecordTurn.at: number
readonly RunRecordTurn.changed: readonly { readonly change: RunRecordChange; readonly from?: string; readonly path: string }[]
readonly RunRecordTurn.kind: "turn"
readonly RunRecordTurn.more?: number
readonly RunRecordTurn.outside?: number
readonly RunRecordTurn.turn: RunRecordTurnRef
RunRecordTurnRef: interface
readonly RunRecordTurnRef.runtime: string
readonly RunRecordTurnRef.sessionId: string
readonly RunRecordTurnRef.turnId: string
RunRecordView: interface
readonly RunRecordView.entries: readonly RunRecordEntry[]
readonly RunRecordView.more: boolean
readonly RunRecordView.project: string
SecretsApi: interface
SecretsApi.describe: (name: string) => Promise<PluginSecretDescription>
SecretsApi.read: (name: string) => Promise<PluginSecretValue>
StoreApi: interface
StoreApi.delete: (key: string) => Promise<boolean>
StoreApi.get: <T = unknown>(key: string) => Promise<T | undefined>
StoreApi.keys: (prefix?: string) => Promise<readonly string[]>
StoreApi.set: (key: string, value: unknown) => Promise<void>
```
