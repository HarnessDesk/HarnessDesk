import type {
  CheckUnseen, LeadAgentChoose, LeadAgentView, LeadWorkCard, LeadWorkJudge, LeadWorkProved, LeadAutonomySet, LeadAutonomyView, LeadSettingsDecide, LeadDeadlineSet, LeadRulesUpdate, LeadRulesView, LeadBriefSettings, LeadDeviceRef, LeadPresenceView, LeadChatControl, LeadWorkBoard, LeadWorkOutcome, LeadSavedApproval, LeadChatControlList, LeadWakeRecord, HostMethodName, HostParams, HostResult, LeadAction, LeadActionInput, LeadCardDecision, LeadChanged, LeadMemory, LeadMemoryChange, LeadMemoryView, LeadPresence, LeadSchedule, LeadProgress, LeadSteer, LeadWaitingChange, LeadWindowProjection, LeadSettingsProjection, LeadSettingsUpdate, LeadThread, WireNotification,
} from '@harnessdesk/protocol'

interface LeadTransport {
  request<M extends HostMethodName>(method: M, params: HostParams<M>): Promise<HostResult<M>>
}
export interface LeadState {
  /** Chats the Lead has written to, their holders and its envelope keys. */
  readonly chats: readonly LeadChatControl[]
  readonly chatControlProblem: LeadChatControlList['problem'] | null
  readonly wakes?: readonly LeadWakeRecord[]
  /** The host's work board, the same projection the phone lists; null until it has been read. */
  readonly work?: LeadWorkBoard | null
  /** What runs the Lead, and which agents may work while nobody is there; null until read. */
  readonly agent?: LeadAgentView | null
  /** What the host says changed while this window was away and what became of each ask; null until read. */
  readonly away?: LeadPresenceView | null
  /** The Lead's memory: Core, Archive, the proposals waiting and the history; null until read. */
  readonly memory?: LeadMemoryView | null
  /** The Lead's settings as the desk holds them, with the proposals the Lead made; null until read. */
  readonly autonomy?: LeadAutonomyView | null
  readonly savedApprovals?: readonly LeadSavedApproval[]
  readonly revokedApprovals?: readonly LeadSavedApproval[]
  readonly personActions: readonly LeadAction[]
  readonly stage: LeadWindowProjection['stage']
  readonly stageReason: LeadWindowProjection['stageReason']
  readonly revision: number
  readonly thread: LeadThread | null
  readonly settings: LeadSettingsProjection | null
  readonly requestInFlight: boolean
  readonly recordedStepInFlight?: boolean
  readonly activity?: LeadWindowProjection['activity']
  /** The host explicitly allows a manual stop even when the goal is already stopped. */
  readonly canStop?: LeadWindowProjection['canStop']
  readonly wayOut: 'resume' | 'decide-plan' | null
  readonly waitReason: LeadWindowProjection['waitReason']
  /** Why the Lead's last request did not complete, in the host's own sentence, and what must be fixed first, if anything. */
  readonly failure?: LeadWindowProjection['failure']
  readonly planConsentExpiresAt: number | null
  /** Where a running goal stands; null whenever the host reports none. */
  readonly progress: LeadProgress | null
  /** The Team of the running goal's latest run, or null. */
  readonly team: string | null
  /** The Lead's checks between turns while a goal runs; null when the host reports none. */
  readonly presence: LeadPresence | null
  /** The person's steers to the running worker in this goal. */
  readonly steers: readonly LeadSteer[] | null
  /** What was written here while the Lead was at work, not said yet. */
  readonly waiting?: LeadWindowProjection['waiting']
  readonly error: 'lead-projection-failed' | null
  /**
   * The host refused a read because no folder is open yet, so it has no Lead
   * journal to read. Cleared by the first projection that arrives.
   */
  readonly projectMissing?: boolean
  /**
   * The host refused a read because the keystore did not release the saved key, and nothing of the Lead's is shown.
   * What runs it needs neither, so that is still offered. Cleared by the first projection that arrives.
   */
  readonly keyLocked?: boolean
}
/** State and actions only. The owner supplies a feature capability, never a runtime id. */
export const createLeadState = (source: LeadTransport, available: () => boolean) => {
  const initial = (): LeadState => ({ chats: [], chatControlProblem: null, savedApprovals: [], revokedApprovals: [], personActions: [], stage: 'idle', stageReason: 'idle', revision: -1, thread: null, settings: null, requestInFlight: false, wayOut: null, waitReason: null, planConsentExpiresAt: null, progress: null, team: null, presence: null, steers: null, error: null })
  let generation = 0
  const transport: LeadTransport = { request: async (method, params) => {
    const started = generation
    try { return await source.request(method, params) }
    finally {
      // Rejected responses must lose their retry/refusal codes across reset too.
      if (started !== generation) throw Object.assign(new Error('Lead settings changed. Try again.'), { code: 'lead-unavailable' })
    }
  } }
  let state = initial(), wakeRevision = -1, agentAsked = 0
  const listeners = new Set<() => void>()
  const check = () => { if (!available()) throw Object.assign(new Error('Lead is unavailable'), { code: 'lead-unavailable' }) }
  const checkRead = () => { check(); if (state.revision < 0 || state.error) throw Object.assign(new Error('Lead is unavailable'), { code: 'lead-unavailable' }) }
  // A read refused for a missing folder is the empty desk's normal state, not a failure; the page says what to do.
  const refusedRead = (error: unknown): never => {
    const code = (error as { wireCode?: string; code?: string } | null)?.wireCode ?? (error as { code?: string } | null)?.code
    if (code === 'lead-project-missing' && available() && state.revision < 0 && !state.projectMissing) {
      state = { ...state, projectMissing: true }
      for (const listener of listeners) listener()
    }
    if (code === 'lead-key-locked' && available() && !state.settings && !state.keyLocked) {
      state = { ...state, keyLocked: true }
      for (const listener of listeners) listener()
    }
    throw error
  }
  const apply = (projection: LeadChanged, requestedFrom?: LeadState) => {
    if (!available()) return
    // A response started before a live update cannot put its older approval
    // snapshot back over that update at the same durable revision.
    // With the key locked away nothing is shown yet, so there is nothing newer for an answer to put itself over.
    if (projection.revision === state.revision && requestedFrom && requestedFrom !== state && !state.keyLocked) return
    if (projection.revision < state.revision || projection.revision === state.revision && 'error' in projection) return
    if (projection.revision === state.revision && !state.error && !('error' in projection)) {
      // Worker approvals are live host relays. Their cards may change while
      // the journal revision used by settings and Resume stays unchanged. So
      // may what a wait is shown as, once more is known of the stored key.
      const approvals = (thread: LeadThread | null) => thread?.cards.filter(card => card.type === 'waiting' && card.kind === 'worker-approval') ?? []
      if (projection.canStop === state.canStop && JSON.stringify(projection.waiting) === JSON.stringify(state.waiting) && projection.recordedStepInFlight === state.recordedStepInFlight && JSON.stringify(projection.activity) === JSON.stringify(state.activity) && projection.requestInFlight === state.requestInFlight && projection.stage === state.stage && projection.stageReason === state.stageReason && projection.waitReason === state.waitReason && projection.wayOut === state.wayOut && projection.settings.key.unreadable === state.settings?.key.unreadable && JSON.stringify(approvals(projection.thread)) === JSON.stringify(approvals(state.thread)) && JSON.stringify(projection.personActions ?? []) === JSON.stringify(state.personActions)) return
    }
    state = 'error' in projection
      ? { ...state, revision: projection.revision, canStop: undefined, wayOut: null, error: projection.error }
      : structuredClone({ chats: state.chats, chatControlProblem: state.chatControlProblem, wakes: state.wakes ?? [], work: state.work ?? null, agent: state.agent ?? null, memory: state.memory ?? null, autonomy: state.autonomy ?? null, savedApprovals: projection.savedApprovals ?? [], revokedApprovals: projection.revokedApprovals ?? [], personActions: projection.personActions ?? [], stage: projection.stage, stageReason: projection.stageReason, revision: projection.revision, thread: projection.thread, settings: projection.settings, wayOut: projection.wayOut,
        requestInFlight: projection.requestInFlight, recordedStepInFlight: projection.recordedStepInFlight, activity: projection.activity, canStop: projection.canStop, waitReason: projection.waitReason, failure: projection.failure, planConsentExpiresAt: projection.planConsentExpiresAt, progress: projection.progress ?? null, team: projection.team ?? null, presence: projection.presence ?? null, steers: projection.steers ?? null, waiting: projection.waiting, error: null })
    for (const listener of listeners) listener()
  }
  // Every board the host sends is whole, so the latest one simply replaces the last.
  const applyWork = (board: LeadWorkBoard) => {
    if (!available() || !Array.isArray(board?.items)) return
    state = { ...state, work: board }
    for (const listener of listeners) listener()
  }
  // One card back from the desk: the board that follows says the same, and until then the card is not left as it was.
  const applyCard = (card: LeadWorkCard) => {
    if (state.work?.items.some(item => item.id === card.id)) applyWork({ ...state.work, items: state.work.items.map(item => item.id === card.id ? card : item) })
  }
  /** Reads who runs the Lead. Of two readings under way the one asked for last stands: a choice made meanwhile is in it. */
  const readAgentView = async (): Promise<LeadAgentView> => {
    const asked = ++agentAsked, view = await transport.request('lead/agent/read', {})
    if (asked === agentAsked) applyAgent(view)
    return view
  }
  // Which agents may work while nobody is there is read and set with the Lead off as well.
  const applyAgent = (view: LeadAgentView) => {
    if (!Array.isArray(view?.agents)) return
    const moved = view.runs === 'agent' && state.agent?.runs !== 'agent'
    state = { ...state, agent: view }
    for (const listener of listeners) listener()
    // Moved off the key while it is locked away: the read the keystore refused goes through now, so it is made once.
    if (moved && state.keyLocked) void readThread().catch(() => {})
  }
  const readThread = async () => { check(); const before = state; const result = await transport.request('lead/thread/read', {}).catch(refusedRead); apply(result, before); return result.thread }
  // Each view is whole; one older than what is shown never replaces it.
  const applyMemory = (view: LeadMemoryView) => {
    if (!available() || !Array.isArray(view?.core) || (state.memory && view.revision < state.memory.revision)) return
    state = { ...state, memory: view }
    for (const listener of listeners) listener()
  }
  const readMemoryView = async () => { check(); const view = await transport.request('lead/memory/view', {}); applyMemory(view); return view }
  // The settings view carries no revision, so the answer to the latest read or decision is the one shown.
  let autonomyVersion = 0
  const applyAutonomy = (view: LeadAutonomyView, version: number) => {
    if (!available() || version !== autonomyVersion || !view?.modes) return
    state = { ...state, autonomy: view }
    for (const listener of listeners) listener()
  }
  const settled = async (read: Promise<LeadAutonomyView>) => { const version = ++autonomyVersion; const view = await read; applyAutonomy(view, version); return view }
  let controlVersion = 0
  const retriedControl = new Set<'transient' | 'escalated'>()
  let controlRetry: ReturnType<typeof setTimeout> | undefined
  let controlRetryKind: 'transient' | 'escalated' | undefined
  const cancelControlRetry = () => { clearTimeout(controlRetry); controlRetry = undefined; controlRetryKind = undefined }
  const applyAway = (view: LeadPresenceView) => {
    if (!available()) return
    state = { ...state, away: view }
    for (const listener of listeners) listener()
  }
  // This window's name to the host, kept across restarts so its seen mark is its own. Storage can be unavailable.
  const device = (): LeadDeviceRef => {
    const key = 'hd-lead-device-v1'
    let id = ''
    try { id = localStorage.getItem(key) ?? '' } catch { /* A fresh id per launch is the fallback. */ }
    if (!/^[A-Za-z0-9._-]{8,48}$/.test(id)) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')
      try { localStorage.setItem(key, id) } catch { /* See above. */ }
    }
    return { id: `window:${id}`, label: 'Desktop' }
  }
  const applyChats = (list: LeadChatControlList) => {
    if (!available()) return
    ++controlVersion
    state = { ...state, chats: list.chats, chatControlProblem: list.problem ?? null }
    // Each retryable state gets one attempt, including an escalation caused
    // by other readers after the initial transient retry has been used.
    const retryKind = list.problem?.kind === 'transient' ? 'transient' : list.problem?.retryable ? 'escalated' : null
    if (retryKind) {
      if (controlRetryKind && controlRetryKind !== retryKind) cancelControlRetry()
      if (!retriedControl.has(retryKind)) {
        retriedControl.add(retryKind)
        controlRetryKind = retryKind
        controlRetry = setTimeout(() => {
          controlRetry = undefined; controlRetryKind = undefined
          if (available()) void readChatControl().catch(() => {})
        }, 750)
      }
    } else { cancelControlRetry(); retriedControl.clear() }
    for (const listener of listeners) listener()
  }
  const readChatControl = async () => {
    check()
    cancelControlRetry()
    const version = ++controlVersion
    try {
      const list = await transport.request('lead/chats/control', {})
      if (version === controlVersion) applyChats(list)
    } catch (failure) {
      if (available() && version === controlVersion) applyChats({ project: null, chats: state.chats,
        problem: { kind: 'transient', message: failure instanceof Error ? failure.message : String(failure) } })
      throw failure
    }
  }
  return {
    get state(): LeadState { return state },
    reset(): void { ++generation; ++autonomyVersion; ++controlVersion; cancelControlRetry(); retriedControl.clear(); state = initial(); wakeRevision = -1; for (const listener of listeners) listener() },
    subscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } },
    changed(notification: WireNotification): void {
      // Another window may have made the choice: one that shows it, or is about to, reads it again.
      if (notification.method === 'lead/agent/changed') { if (agentAsked) void readAgentView().catch(() => {}); return }
      if (!available()) return
      if (notification.method === 'lead/changed') apply(notification.params)
      else if (notification.method === 'lead/chats/controlChanged') applyChats(notification.params)
      else if (notification.method === 'lead/work/changed') applyWork(notification.params)
      else if (notification.method === 'lead/presence/changed') void transport.request('lead/presence/read', { device: device() }).then(applyAway, () => {})
      else if (notification.method === 'lead/memory/changed' && notification.params.revision > (state.memory?.revision ?? -1)) void readMemoryView().catch(() => {})
      else if (notification.method === 'lead/autonomy/changed') void settled(transport.request('lead/autonomy/read', {})).catch(() => {})
    },
    readChatControl,
    async resetChatControl() { check(); applyChats(await transport.request('lead/chats/resetControl', {})) },
    async takeOverChat(id: string) { check(); applyChats(await transport.request('lead/chat/takeOver', { id })) },
    async handBackChat(id: string) { check(); applyChats(await transport.request('lead/chat/handBack', { id })) },
    async readWakes() {
      check(); const result = await transport.request('lead/wakes/read', {})
      if (available() && result.revision >= wakeRevision) {
        wakeRevision = result.revision; state = { ...state, wakes: result.wakes }
        for (const listener of listeners) listener()
      }
      return result
    },
    /** Looking at the Lead marks this window as seen; after a long absence the host hands back one digest of what changed. */
    async readAway(options: { readonly active?: boolean; readonly recap?: boolean } = {}) { check(); const view = await transport.request('lead/presence/read', { device: device(), ...options }); applyAway(view); return view },
    async dismissDigest(digest: string) { check(); const view = await transport.request('lead/presence/dismiss', { device: device(), digest }); applyAway(view); return view },
    async readBrief(): Promise<LeadBriefSettings> { check(); return transport.request('lead/brief/read', {}) },
    async updateBrief(update: { readonly enabled?: boolean; readonly at?: string }): Promise<LeadBriefSettings> { check(); return transport.request('lead/brief/update', update) },
    async readAutonomy(): Promise<LeadAutonomyView> { check(); return settled(transport.request('lead/autonomy/read', {})) },
    async setAutonomy(set: LeadAutonomySet): Promise<LeadAutonomyView> { check(); return settled(transport.request('lead/autonomy/set', set)) },
    /** The person's Apply or No on a settings proposal the Lead made. Apply makes exactly the change the card shows. */
    async decideSettings(decision: LeadSettingsDecide): Promise<LeadAutonomyView> { check(); return settled(transport.request('lead/settings/decide', decision)) },
    async readRules(): Promise<LeadRulesView> { check(); return transport.request('lead/rules/read', {}) },
    async updateRules(update: LeadRulesUpdate): Promise<LeadRulesView> { check(); return transport.request('lead/rules/update', update) },
    async setDeadline(set: LeadDeadlineSet): Promise<LeadAutonomyView> { check(); return transport.request('lead/deadline/set', set) },
    async readWork() { check(); const board = await transport.request('lead/work/list', {}); applyWork(board); return board },
    /** The person's Done or Drop. It closes the record only; chats, Teams and pull requests are left as they are. */
    async closeWork(id: string, outcome: LeadWorkOutcome) { check(); const board = await transport.request('lead/work/close', { id, outcome }); applyWork(board); return board },
    /** Finds out what a line, or every line still open, needs. The person's press, so it may ask another agent. */
    async checkWork(id: string, line?: string): Promise<LeadWorkProved> {
      check(); const proved = await transport.request('lead/work/check', { id, ...(line ? { line } : {}), asked: true }); applyCard(proved.card); return proved
    },
    /** The person's yes to the command a line's check runs. Without `answer` the desk says what it would run, and runs nothing it has not run here before. */
    async approveWorkCheck(id: string, line: string, answer?: { readonly seen: string; readonly digest: string; readonly folder: string }): Promise<{ readonly kind: 'proved'; readonly proved: LeadWorkProved } | { readonly kind: 'unseen'; readonly unseen: CheckUnseen }> {
      check()
      try {
        const proved = await transport.request('lead/work/approve', { id, line, ...answer })
        applyCard(proved.card); return { kind: 'proved', proved }
      } catch (error) {
        const refusal = error as { code?: unknown; wireCode?: unknown; data?: unknown }
        if ((refusal.code === 'checkUnseen' || refusal.wireCode === 'checkUnseen') && refusal.data) return { kind: 'unseen', unseen: refusal.data as CheckUnseen }
        throw error
      }
    },
    /** The person's word on one line: they checked it, or it is not needed after all. */
    async judgeWork(id: string, line: string, say: LeadWorkJudge['say'], version: string | null): Promise<LeadWorkCard> { check(); const card = await transport.request('lead/work/judge', { id, line, say, ...(version === null ? {} : { version }) }); applyCard(card); return card },
    readAgent: (): Promise<LeadAgentView> => readAgentView(),
    async chooseAgent(choice: LeadAgentChoose): Promise<LeadAgentView> { check(); const view = await transport.request('lead/agent/choose', choice); ++agentAsked; applyAgent(view); return view },
    /** Whether one agent may work while nobody is there. Either answer is kept, so the question is asked once. */
    async setAgentAway(agent: string, on: boolean): Promise<LeadAgentView> { const view = await transport.request('lead/agent/away', { agent, on }); ++agentAsked; applyAgent(view); return view },
    /** The person's cancel of a reminder that has not fired; the board comes back with it marked cancelled. */
    async cancelReminder(id: string) { check(); const board = await transport.request('lead/reminder/cancel', { id }); applyWork(board); return board },
    /** The person's clear of a reminder that fired: it leaves the board and the Lead's notes, and is never said again (#2144). */
    async clearReminder(id: string) { check(); const board = await transport.request('lead/reminder/clear', { id }); applyWork(board); return board },
    readThread,
    async readSettings() { check(); const before = state; const result = await transport.request('lead/settings/read', {}).catch(refusedRead); apply(result, before); return result.settings },
    async send(text: string, idempotencyKey: string, ask?: string) {
      // An answer that names its question never waits. Ordinary messages may queue while the Lead is at work.
      check(); const receipt = await transport.request('lead/thread/send', { text, idempotencyKey, device: device(), ask: ask ?? null, ...(ask === undefined ? { queue: true as const } : {}) })
      check()
      const before = state, result = await transport.request('lead/thread/read', {}); apply(result, before); return receipt
    },
    /** Changes what waits: its words, its place, its going at all or at once. */
    async changeWaiting(change: LeadWaitingChange) { check(); const before = state, result = await transport.request('lead/thread/waiting', change); apply(result, before); return result },
    async revokeApproval(input: { readonly id: string; readonly contractDigest: string }) { check(); const before = state, result = await transport.request('lead/approval/revoke', input); apply(result, before); return result },
    async perform(input: LeadActionInput) { check(); const before = state, result = await transport.request('lead/action/perform', input); apply(result, before); return result },
    async decide(decision: LeadCardDecision) { check(); const before = state, result = await transport.request('lead/card/decide', decision); apply(result, before); return result },
    async updateSettings(update: Omit<LeadSettingsUpdate, 'expectedRevision'>) {
      checkRead()
      const retryable = update.credential === undefined && (update.name !== undefined
        ? Object.keys(update).length === 1 : update.caps !== undefined || update.policy !== undefined)
      let result: HostResult<'lead/settings/update'>, before = state
      try { result = await transport.request('lead/settings/update', { ...update, expectedRevision: state.revision }) }
      catch (error) {
        const code = (error as { wireCode?: string; code?: string })?.wireCode ?? (error as { code?: string })?.code
        if (!retryable || code !== 'lead-revision-stale') throw error
        before = state
        const fresh = await transport.request('lead/settings/read', {}); apply(fresh, before); checkRead()
        before = state
        result = await transport.request('lead/settings/update', { ...update, expectedRevision: state.revision })
      }
      if ('thread' in result) apply(result, before)
      else if (available() && state.settings && result.revision >= state.revision) {
        // A name receipt grants no fresh thread or authority facts. Keep the
        // scanned revision until a full projection arrives through read/change.
        state = { ...state, settings: { ...state.settings, name: result.settings.name, nameChosen: result.settings.nameChosen ?? true } }
        for (const listener of listeners) listener()
      }
      return result
    },
    async stop() { checkRead(); const before = state, result = await transport.request('lead/stop', { expectedRevision: state.revision }); apply(result, before); return result },
    /** Words for the goal's running worker, taken mid-turn without a restart. */
    async steer(text: string) { checkRead(); const before = state, result = await transport.request('lead/steer', { text }); apply(result, before); return result },
    /** The timetable and the kept lines are the person's files: read and written whole, never part of the thread. */
    async readSchedule() { check(); return transport.request('lead/schedule/read', {}) },
    async updateSchedule(schedule: LeadSchedule) { check(); return transport.request('lead/schedule/update', { schedule }) },
    async controlRepeat(taskId: string, action: 'pause' | 'resume' | 'stop' | 'run-now') { check(); return transport.request('lead/repeat/control', { taskId, action }) },
    async raiseLimit(logicalGoalId: string, caps: LeadSettingsProjection['caps']) {
      checkRead(); const before = state
      const result = await transport.request('lead/budget/raise', { logicalGoalId, caps, expectedRevision: state.revision })
      apply(result, before); return result
    },
    /** The person's money limit, or null for Off. Its own method so the phone can carry it without settings authority. */
    async setSpendLimit(usdMicros: number | null) {
      checkRead(); const before = state
      const result = await transport.request('lead/spendLimit/set', { usdMicros, expectedRevision: state.revision })
      apply(result, before); return result
    },
    async readMemory() { check(); return transport.request('lead/memory/read', {}) },
    readMemoryView,
    /** Keep, Edit, No, Forget, Undo and the rest: the host answers with the whole view. */
    async changeMemory(change: LeadMemoryChange) { check(); const view = await transport.request('lead/memory/change', change); applyMemory(view); return view },
    async updateMemory(memory: LeadMemory) { check(); return transport.request('lead/memory/update', { memory }) },
    async resume() { checkRead(); const before = state, result = await transport.request('lead/resume', { expectedRevision: state.revision }); apply(result, before); return result },
    /** How full the conversation is, the cache's share and the checkpoints kept: facts, read when shown. */
    async readContext() { check(); return transport.request('lead/context/read', {}) },
    /** The person's "Summarise now". Refused while the Lead is answering. */
    async compactContext() { check(); return transport.request('lead/context/compact', {}) },
  }
}
