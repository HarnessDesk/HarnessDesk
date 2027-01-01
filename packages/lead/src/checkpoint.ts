import { parseLeadWorkerCompletion, parseLeadAutonomyRecord, parseLeadAutonomyRules, parseLeadWorkerApprovalRule, leadWorkerRuleInProject, boundLeadApprovalEntries, LEAD_APPROVAL_HISTORY_BYTES, LEAD_LIMITS, type LeadWorkerApprovalRule } from '@harnessdesk/protocol'
import { parseLeadDecisionMessage, parseLeadWakeLog, parseLeadOrigin, parseLeadHandback, parseLeadFollowPreferences, parseLeadPullRequest, parseLeadMessage, parseLeadThreadSend, parseLeadAcceptanceContract, parseLeadCard, parseLeadPermissionPolicy, parseLeadCaps } from '@harnessdesk/protocol'
import { parseLeadOwnedPush, parseLeadPublicationOperation, parseLeadJournalRecord, parseLeadRunIdentity, parseLeadRunEvidence } from './journal.js'
import { LEAD_ACCEPTED_TEAMS, initialLeadState, initialLeadContext, leadPersonSendOf, removedWorkerApprovalNotice, retireLeadWorkerApprovals, fenceLeadWorkerDispatch, type LeadState, type LeadAttemptState } from './state.js'
import { parseLeadBudgetLedger } from './budget.js'
import { initialLeadMemoryCore, parseLeadMemoryCore } from './memory.js'
import { initialLeadChatHandles, parseLeadChatHandles } from './chat-handles.js'

export interface LeadJournalCheckpoint {
  readonly type: 'checkpoint'; readonly version: 1; readonly seq: number; readonly head: string
  readonly state: Omit<LeadState, 'attempts' | 'mentionStopOneShot' | 'personStopAfterMention' | 'personStopProcessSeq' | 'managementAt' | 'stoppedAt' | 'held' | 'heldUntil' | 'lastPersonSend'> & { readonly mentionStopOneShot?: boolean; readonly personStopAfterMention?: boolean; readonly personStopProcessSeq?: number; readonly managementAt?: number; readonly currentManagementAt?: number; readonly stoppedAt?: number; readonly held?: boolean; readonly heldUntil?: number; readonly attempts: readonly (readonly [string, LeadAttemptState])[] }
}
/** What a checkpoint that does not say is read as: a thread somebody stopped, and no limit did, is still held. */
const heldUnsaid = (state: Pick<LeadState, 'phase' | 'budget'>): boolean => state.phase === 'stopped' && (state.budget?.stop?.reason ?? 'cancelled') === 'cancelled'
export const leadCheckpoint = (state: LeadState, head: string): LeadJournalCheckpoint => {
  const { mentionStopOneShot, personStopAfterMention, personStopProcessSeq, managementAt, stoppedAt, held, heldUntil, lastPersonSend: _lastPersonSend, ...rest } = state
  return { type: 'checkpoint', version: 1, seq: state.seq, head,
    // A version from before a field refuses a thread that has it, so each is written only when it says something.
    state: { ...rest, ...(held !== heldUnsaid(state) ? { held } : {}), ...(mentionStopOneShot ? { mentionStopOneShot: true } : {}), ...(personStopAfterMention ? { personStopAfterMention: true } : {}), ...(personStopProcessSeq !== null ? { personStopProcessSeq } : {}),
      // Times are written only when known, so a checkpoint with none reads as one from before them.
      ...(managementAt !== null ? { currentManagementAt: managementAt } : {}), ...(stoppedAt !== null ? { stoppedAt } : {}), ...(heldUntil !== null ? { heldUntil } : {}), attempts: [...state.attempts] } }
}
const assert = (condition: unknown): void => { if (!condition) throw new Error('lead-journal-checkpoint') }
/** Checkpoints are host-owned, hash-anchored snapshots, never model-supplied records. */
export const parseLeadCheckpoint = (value: unknown): { checkpoint: LeadJournalCheckpoint; state: LeadState } => {
  const checkpoint = value as LeadJournalCheckpoint
  assert(checkpoint && checkpoint.type === 'checkpoint' && checkpoint.version === 1 && /^[a-f0-9]{64}$/.test(checkpoint.head))
  assert(Object.keys(checkpoint).sort().join() === ['type', 'version', 'seq', 'head', 'state'].sort().join())
  assert(checkpoint.state)
  // An older checkpoint stamped the last management record, which may describe another phase.
  const { managementAt: legacyManagementAt, currentManagementAt, ...stored } = checkpoint.state
  assert(legacyManagementAt == null || Number.isSafeInteger(legacyManagementAt) && legacyManagementAt >= 0)
  // Step 9 had no thread records. Add only the complete, absent thread suffix;
  // retain the original checkpoint object for its authenticated-byte checksum.
  const legacy = stored && !['messages', 'olderMessages', 'sends'].some(key => Object.hasOwn(stored, key))
  const threadSource = legacy ? { ...stored, messages: [], olderMessages: 0, sends: [] } : stored
  // Earlier checkpoints predate inline ordering; their retained card order is
  // preserved at the retained suffix boundary. Stable ordering puts all saved
  // cards after that message and before the next journal write.
  const namedSource = threadSource && { ...threadSource, completedBudgets: Object.hasOwn(threadSource, 'completedBudgets') ? threadSource.completedBudgets : [], decisionRevision: threadSource.decisionRevision ?? threadSource.seq, wakes: threadSource.wakes ?? [], nameChosen: threadSource.nameChosen ?? (threadSource.messages.length > 0 || threadSource.olderMessages > 0), name: Object.hasOwn(threadSource, 'name') ? threadSource.name : 'dex', decisionMessages: Object.hasOwn(threadSource, 'decisionMessages') ? threadSource.decisionMessages : [] }
  const followSource = namedSource && { ...namedSource, follow: Object.hasOwn(namedSource, 'follow') ? namedSource.follow : { checks: true, reviews: true }, pr: Object.hasOwn(namedSource, 'pr') ? namedSource.pr : null, publication: Object.hasOwn(namedSource, 'publication') ? namedSource.publication : null, ownedPush: Object.hasOwn(namedSource, 'ownedPush') ? namedSource.ownedPush : null }
  const repairSource = followSource && { ...followSource, workerAuditWait: Object.hasOwn(followSource, 'workerAuditWait') ? followSource.workerAuditWait : false, orphanedWorkerDispatch: followSource.orphanedWorkerDispatch ?? null, workerApprovals: Object.hasOwn(followSource, 'workerApprovals') ? followSource.workerApprovals : [], goalStartedSeq: Object.hasOwn(followSource, 'goalStartedSeq') ? followSource.goalStartedSeq : 0, chatEffectsSinceReply: followSource.chatEffectsSinceReply ?? { started: 0, sent: 0, stopped: 0 }, origin: followSource.origin ?? null, originKey: followSource.originKey ?? null, retryResult: followSource.retryResult ?? null, chatEffectsAcknowledged: followSource.chatEffectsAcknowledged ?? false, secondLooks: followSource.secondLooks ?? [], raisedFrom: followSource.raisedFrom ?? null, spendLimit: followSource.spendLimit ?? null, handbacks: followSource.handbacks ?? [], handbackLimit: followSource.handbackLimit ?? false, ciPassed: followSource.ciPassed ?? [] }
  const positioned = repairSource && !Object.hasOwn(repairSource, 'cardPositions')
    ? { ...repairSource, cardPositions: Object.fromEntries(threadSource.cards.map(card => [card.id, Math.max(1, ...threadSource.messages.map(message => message.revision))])) } : repairSource
  // Checkpoints before accepted Teams were kept across goals carry none.
  const accepted = positioned && { ...positioned, acceptedTeams: Object.hasOwn(positioned, 'acceptedTeams') ? positioned.acceptedTeams : [] }
  // Checkpoints before autonomy and rules carry none: the defaults.
  const ruled = accepted && { ...accepted, autonomy: Object.hasOwn(accepted, 'autonomy') ? accepted.autonomy : null }
  // Checkpoints before the context engine carry no epoch: the stored conversation starts at the first.
  const contextual = ruled && { ...ruled, context: Object.hasOwn(ruled, 'context') ? accepted.context : initialLeadContext() }
  // Checkpoints before the memory store carry no Core: the host journals it again when it opens.
  const remembered = contextual && { ...contextual, memory: Object.hasOwn(contextual, 'memory') ? contextual.memory : initialLeadMemoryCore() }
  // Checkpoints before epoch snapshots carry none: the next build records one.
  const epoched = remembered && { ...remembered, memoryEpoch: Object.hasOwn(remembered, 'memoryEpoch') ? remembered.memoryEpoch : null }
  // Checkpoints before chat handles carry none: the next chat the Lead sees is the first named.
  const source = epoched && { ...epoched, workerCompletions: Object.hasOwn(epoched, 'workerCompletions') ? epoched.workerCompletions : [], chatHandles: Object.hasOwn(epoched, 'chatHandles') ? epoched.chatHandles : initialLeadChatHandles(),
    mentionStopOneShot: Object.hasOwn(epoched, 'mentionStopOneShot') ? epoched.mentionStopOneShot : false,
    personStopAfterMention: Object.hasOwn(epoched, 'personStopAfterMention') ? epoched.personStopAfterMention : false,
    personStopProcessSeq: Object.hasOwn(epoched, 'personStopProcessSeq') ? epoched.personStopProcessSeq : null,
    managementAt: currentManagementAt ?? null,
    stoppedAt: Object.hasOwn(epoched, 'stoppedAt') ? epoched.stoppedAt : null,
    held: Object.hasOwn(epoched, 'held') ? epoched.held : heldUnsaid(epoched),
    // Never written: a version from before it would refuse the thread. The messages that are kept say it again.
    lastPersonSend: null,
    heldUntil: Object.hasOwn(epoched, 'heldUntil') ? epoched.heldUntil : null }
  assert(source && Object.keys(source).sort().join() === Object.keys(initialLeadState()).sort().join())
  assert(Array.isArray(source.workerCompletions))
  for (const notice of source.workerCompletions) parseLeadWorkerCompletion(notice)
  const context = source.context
  assert(context && typeof context === 'object' && Object.keys(context).sort().join() === 'epoch,failures,last,pending' &&
    Number.isSafeInteger(context.epoch) && context.epoch >= 0 && Number.isSafeInteger(context.failures) && context.failures >= 0 &&
    (context.pending === null || typeof context.pending === 'object' && /^[A-Za-z0-9._:/@-]{1,256}$/.test(context.pending.id) && ['soft', 'hard', 'manual', 'overflow'].includes(context.pending.trigger)) &&
    (context.last === null || typeof context.last === 'object' && /^[A-Za-z0-9._:/@-]{1,256}$/.test(context.last.id)))
  parseLeadMemoryCore(source.memory)
  try { parseLeadChatHandles(source.chatHandles) } catch { assert(false) }
  const frozen = source.memoryEpoch
  assert(frozen === null || typeof frozen === 'object' && ['epoch,goal,memory', 'epoch,goal,memory,rules'].includes(Object.keys(frozen).sort().join()) && Number.isSafeInteger(frozen.epoch) && frozen.epoch >= 0 &&
    typeof frozen.goal === 'string' && (frozen.goal === '' || /^[A-Za-z0-9._:/@-]{1,256}$/.test(frozen.goal)))
  if (frozen) parseLeadMemoryCore(frozen.memory)
  if (frozen && Object.hasOwn(frozen, 'rules')) try { parseLeadAutonomyRules(frozen.rules) } catch { assert(false) }
  assert(Number.isSafeInteger(source.decisionRevision) && source.decisionRevision >= 0 && source.decisionRevision <= source.seq)
  assert(Number.isSafeInteger(source.goalStartedSeq) && source.goalStartedSeq >= 0 && source.goalStartedSeq <= source.seq)
  const effects = source.chatEffectsSinceReply
  assert(effects && typeof effects === 'object' && Object.keys(effects).sort().join() === 'sent,started,stopped' &&
    [effects.started, effects.sent, effects.stopped].every(count => Number.isSafeInteger(count) && count >= 0 && count <= source.seq))
  if (source.origin !== null) parseLeadOrigin(source.origin)
  assert(source.originKey === null || typeof source.originKey === 'string' && /^[A-Za-z0-9._:/@-]{1,256}$/.test(source.originKey))
  assert(Array.isArray(source.secondLooks) && source.secondLooks.length <= 128 && new Set(source.secondLooks.map(look => look.stopKey)).size === source.secondLooks.length && source.secondLooks.every(look => typeof look.runId === 'string' && typeof look.stopKey === 'string' && /^[A-Za-z0-9._:/@-]{1,256}$/.test(look.stopKey) && Number.isSafeInteger(look.at) && look.at >= 0))
  assert(Array.isArray(source.handbacks) && source.handbacks.length <= 64 && new Set(source.handbacks.map(op => op.key)).size === source.handbacks.length)
  source.handbacks.forEach(op => parseLeadHandback(op))
  assert(typeof source.handbackLimit === 'boolean' && Array.isArray(source.ciPassed) && source.ciPassed.length <= 64 && source.ciPassed.every(head => /^[a-f0-9]{40,64}$/.test(head)))
  parseLeadFollowPreferences(source.follow)
  if (source.pr !== null) parseLeadPullRequest(source.pr)
  if (source.publication !== null) parseLeadPublicationOperation(source.publication)
  if (source.ownedPush !== null) parseLeadOwnedPush(source.ownedPush)
  parseLeadWakeLog({ revision: source.seq, wakes: source.wakes })
  assert(typeof source.nameChosen === 'boolean')
  assert(source.name === 'dex' || source.name === 'lex')
  assert(Array.isArray(source.decisionMessages) && source.decisionMessages.length <= 64)
  for (const message of source.decisionMessages) {
    parseLeadDecisionMessage(message)
    assert(Number.isSafeInteger(message.position) && message.position > 0 && message.position <= source.seq)
  }
  assert(Number.isSafeInteger(source.seq) && source.seq > 0 && source.seq === checkpoint.seq)
  assert(['draft', 'planning', 'awaiting-plan', 'running', 'waiting-for-user', 'following', 'accepted', 'declined', 'stopped'].includes(source.phase))
  parseLeadJournalRecord({ version: 1, seq: 1, type: 'management', phase: 'waiting-for-user', reason: source.managementReason })
  assert(source.managementAt === null || Number.isSafeInteger(source.managementAt) && source.managementAt! >= 0)
  assert(source.stoppedAt === null || Number.isSafeInteger(source.stoppedAt) && source.stoppedAt! >= 0)
  assert(typeof source.held === 'boolean' && (source.heldUntil === null || Number.isSafeInteger(source.heldUntil) && source.heldUntil! >= 0))
  assert(Array.isArray(source.messages) && source.messages.length <= 256 && Number.isSafeInteger(source.olderMessages) && source.olderMessages >= 0)
  let messages = source.messages.map(message => parseLeadMessage(message))
  assert(new Set(messages.map(message => message.id)).size === messages.length && messages.every(message => message.revision <= source.seq))
  const lastPersonSend = messages.reduce<LeadState['lastPersonSend']>((last, message) => leadPersonSendOf(message) ?? last, null)
  assert(Array.isArray(source.sends) && source.sends.length <= 4096 && new Set(source.sends.map(send => send.key)).size === source.sends.length)
  for (const send of source.sends) {
    assert(Object.keys(send).sort().join() === ['key', 'messageId', 'revision'].sort().join())
    parseLeadThreadSend({ idempotencyKey: send.key, text: 'receipt' })
    assert(Number.isSafeInteger(send.revision) && send.revision > 0 && send.revision <= source.seq && send.messageId === `message-${send.revision}`)
  }
  const policy = source.policy === null ? null : parseLeadPermissionPolicy(source.policy)
  const contract = source.contract === null ? null : parseLeadAcceptanceContract(source.contract)
  assert(typeof source.workerAuditWait === 'boolean')
  assert(!source.workerAuditWait || !['stopped', 'accepted', 'declined'].includes(source.phase))
  assert(Array.isArray(source.workerApprovals) && source.workerApprovals.length <= 128)
  let removed = false
  const workerApprovals = source.workerApprovals.flatMap(stored => {
    let rule: LeadWorkerApprovalRule
    try { rule = parseLeadWorkerApprovalRule(stored) }
    catch (error) {
      if ((error as Error).message !== 'lead-worker-approval-obsolete') throw error
      removed = true
      if ((stored as LeadWorkerApprovalRule).key?.kind !== 'fileChange') return []
      rule = parseLeadWorkerApprovalRule(stored, true)
    }
    assert(contract && source.consent && !['stopped', 'accepted', 'declined'].includes(source.phase) && (rule.revoked || rule.contractDigest === contract.digest) && rule.goalStartedSeq === source.goalStartedSeq)
    if (!rule.revoked && !leadWorkerRuleInProject(rule.key, contract!.project.path)) {
      removed = true
      if (!rule.dispatch) rule = { ...rule, revoked: true }
    }
    // Upgrade the retained portion of round-one notices without keeping them in conversation history.
    const old = messages.filter(message => message.approval?.ruleId === rule.id && message.approval?.diff !== undefined && !/^worker-rule-(?:orphan|reviewed)-/.test(message.id)).reverse()
    if (rule.key.kind === 'fileChange' && rule.entries === undefined && old.length) rule = { ...rule, entries: boundLeadApprovalEntries(old.map((message, index) => ({ id: `audit-${message.revision}`, number: rule.count - index, diff: message.approval!.diff! })).filter(entry => entry.number > 0)) }
    assert(!rule.entries || rule.entries.every(entry => Number(entry.id.slice(6)) <= source.seq))
    return [rule]
  })
  assert(new Set(workerApprovals.map(rule => rule.id)).size === workerApprovals.length && new Set(workerApprovals.filter(rule => !rule.revoked).map(rule => JSON.stringify(rule.key))).size === workerApprovals.filter(rule => !rule.revoked).length)
  const orphan = source.orphanedWorkerDispatch
  if (orphan !== null) {
    assert(Object.keys(orphan).sort().join() === 'diff,id,phase,reason,revision' && orphan.revision <= source.seq &&
      !['stopped', 'accepted', 'declined'].includes(source.phase) && !workerApprovals.some(rule => !rule.revoked && rule.id === orphan.id) &&
      ['draft', 'planning', 'awaiting-plan', 'running', 'waiting-for-user', 'following'].includes(orphan.phase) && !workerApprovals.some(rule => rule.dispatch))
    parseLeadJournalRecord({ version: 1, seq: orphan.revision, type: 'worker-rule-dispatch', id: orphan.id, diff: orphan.diff })
    parseLeadJournalRecord({ version: 1, seq: 1, type: 'management', phase: 'waiting-for-user', reason: orphan.reason })
  }
  assert(workerApprovals.filter(rule => rule.dispatch).length <= 1)
  for (const rule of workerApprovals) if (rule.dispatch) assert(rule.dispatch.revision <= source.seq)
  assert(new TextEncoder().encode(JSON.stringify(workerApprovals.map(rule => rule.entries ?? []))).byteLength <= LEAD_APPROVAL_HISTORY_BYTES)
  messages = messages.filter(message => !message.approval || /^worker-rule-(?:orphan|reviewed)-/.test(message.id))
  if (removed) messages = [...removedWorkerApprovalNotice(messages, source.seq)]
  assert(Array.isArray(source.completedBudgets) && source.completedBudgets.length <= 64)
  const completedBudgets = source.completedBudgets.map(value => parseLeadBudgetLedger(value))
  assert(new Set(completedBudgets.map(budget => budget.logicalGoalId)).size === completedBudgets.length)
  // Any finished goal begins the next one, so an earlier goal may have ended at
  // an allowance or an unconfirmed spend, or been accepted with no stop at all.
  assert(completedBudgets.every(budget => budget.requests.length === 0))
  const budget = source.budget === null ? null : parseLeadBudgetLedger(source.budget)
  if (source.raisedFrom !== null) {
    const raisedFrom = parseLeadCaps(source.raisedFrom)
    assert(budget && raisedFrom.usdMicros <= budget.caps.usdMicros && raisedFrom.rounds <= budget.caps.rounds)
  }
  if (source.spendLimit !== null) {
    const limit = source.spendLimit
    assert(limit && typeof limit === 'object' && Object.keys(limit).join() === 'usdMicros' && (limit.usdMicros === null ||
      Number.isSafeInteger(limit.usdMicros) && limit.usdMicros >= 0 && limit.usdMicros <= LEAD_LIMITS.maxUsdMicros))
  }
  if (source.autonomy !== null) assert(JSON.stringify(parseLeadAutonomyRecord(source.autonomy)) === JSON.stringify(source.autonomy))
  assert(!budget?.stop || ['stopped', 'accepted', 'declined'].includes(source.phase))
  assert(source.personStopProcessSeq === null || Number.isSafeInteger(source.personStopProcessSeq) && source.personStopProcessSeq! > 0 && source.personStopProcessSeq! <= source.seq && source.phase === 'stopped' && !source.mentionStopOneShot)
  assert(typeof source.personStopAfterMention === 'boolean')
  assert(!source.personStopAfterMention || source.phase === 'stopped' && source.stopEffectsPending !== null && !source.mentionStopOneShot)
  assert(typeof source.mentionStopOneShot === 'boolean')
  assert(!source.mentionStopOneShot || source.phase === 'stopped' && source.stopEffectsPending === null)
  assert(typeof source.chatEffectsAcknowledged === 'boolean')
  assert(source.stopEffectsPending === null || Number.isSafeInteger(source.stopEffectsPending) && source.stopEffectsPending > 0 && source.stopEffectsPending <= source.seq && (budget?.stop || source.phase === 'stopped'))
  assert(typeof source.recoveryBlocked === 'boolean' && Array.isArray(source.cards) && source.cards.length <= 64)
  const cards = source.cards.map(card => parseLeadCard(card))
  assert(new Set(cards.map(card => card.id)).size === cards.length)
  assert(source.cardPositions && Object.keys(source.cardPositions).length === cards.length)
  for (const card of cards) assert(Number.isSafeInteger(source.cardPositions[card.id]) && source.cardPositions[card.id]! > 0 && source.cardPositions[card.id]! <= Math.max(source.seq, Math.max(0, ...messages.map(message => message.revision)) + cards.length))
  assert(source.cardRevisions && Object.keys(source.cardRevisions).length === cards.length)
  for (const card of cards) assert(Number.isInteger(source.cardRevisions[card.id]) && source.cardRevisions[card.id]! >= 1 && source.cardRevisions[card.id]! <= 32)
  if (source.retryResult !== null) {
    const retry = source.retryResult
    assert(Object.keys(retry).sort().join() === ['id', 'revision', 'digest', 'goal'].sort().join())
    assert(retry.goal === (source.budget?.logicalGoalId ?? null) && retry.digest === source.contract?.digest &&
      source.cards.some(card => card.type === 'result' && card.id === retry.id && card.revision === retry.revision && card.contractDigest === retry.digest) &&
      !source.decidedCards.includes(`${retry.id}:${retry.revision}`))
  }
  assert(Array.isArray(source.decidedCards) && source.decidedCards.length <= 2048 && source.decidedCards.every(key => typeof key === 'string' && key.length <= 300))
  assert(Array.isArray(source.steps) && source.steps.length <= 64)
  const steps = source.steps.map(step => {
    assert(step && Object.keys(step).sort().join() === ['id', 'state', 'attemptId', ...(Object.hasOwn(step, 'contractDigest') ? ['contractDigest'] : [])].sort().join())
    assert(contract?.steps.some(approved => approved.id === step.id) && ['pending', 'admitted', 'started', 'uncertain'].includes(step.state))
    assert(step.attemptId === null || typeof step.attemptId === 'string' && step.attemptId.length <= 256)
    assert(!Object.hasOwn(step, 'contractDigest') || step.contractDigest === null || typeof step.contractDigest === 'string' && /^[a-f0-9]{64}$/.test(step.contractDigest))
    // An older snapshot cannot prove the digest at admission. Keep it unknown;
    // the host guard must not adopt the latest plan as an old run's binding.
    return { ...step, contractDigest: step.contractDigest ?? null }
  })
  assert(Array.isArray(source.teams) && source.teams.length <= 4096 && source.teams.every(id => typeof id === 'string' && /^[A-Za-z0-9._:/@-]{1,256}$/.test(id)))
  assert(Array.isArray(source.acceptedTeams) && source.acceptedTeams.length <= LEAD_ACCEPTED_TEAMS && source.acceptedTeams.every(one =>
    one && typeof one === 'object' && Object.keys(one).sort().join() === 'step,team' && typeof one.team === 'string' && /^[A-Za-z0-9._:/@-]{1,256}$/.test(one.team) &&
    (one.step === null || typeof one.step === 'string' && one.step.length <= 4096)))
  assert(new Set(source.acceptedTeams.map(one => one.team)).size === source.acceptedTeams.length)
  assert(Array.isArray(source.runs) && source.runs.length <= 64)
  const runs = source.runs.map(parseLeadRunIdentity)
  assert(Array.isArray(source.attempts) && source.attempts.length <= 4096)
  const attempts = new Map<string, LeadAttemptState>()
  for (const entry of source.attempts) {
    assert(Array.isArray(entry) && entry.length === 2)
    const [key, attempt] = entry
    assert(key === attempt.id && !attempts.has(key))
    assert(Object.keys(attempt).sort().join() === ['id', 'correlationId', 'method', 'action', 'kind', 'stepId', 'arguments', 'phase', 'effect', 'dispatched', 'outcome', 'recoveryReported', 'evidence', 'evidenceSeq', 'resolutionPending', 'contested'].sort().join())
    parseLeadJournalRecord({ version: 1, seq: 1, type: 'attempt', id: key, correlationId: attempt.correlationId, method: attempt.method, action: attempt.action,
      kind: attempt.kind, stepId: attempt.stepId, arguments: attempt.arguments, policyRevision: null, projectPolicyRevision: null, contractRevision: null })
    assert(['attempted', 'decided', 'started', 'finished'].includes(attempt.phase) && [null, 'allow', 'ask', 'deny'].includes(attempt.effect))
    assert(typeof attempt.dispatched === 'boolean' && typeof attempt.recoveryReported === 'boolean' && typeof attempt.resolutionPending === 'boolean' && typeof attempt.contested === 'boolean')
    assert([null, 'succeeded', 'failed', 'denied', 'asked', 'malformed', 'uncertain', 'interrupted'].includes(attempt.outcome))
    if (attempt.evidence === null) assert(attempt.evidenceSeq === null)
    else {
      assert(Number.isSafeInteger(attempt.evidenceSeq) && attempt.evidenceSeq! > 0 && attempt.evidenceSeq! <= source.seq)
      assert(parseLeadRunEvidence(attempt.evidence).every(identity => identity.correlationId === attempt.correlationId))
    }
    attempts.set(key, structuredClone(attempt))
  }
  // Older recovery removed terminal rows from the index while keeping the
  // started step and its authenticated evidence. Restore only that proven
  // binding; missing lookup rows never prove an execution or its termination.
  for (const step of steps) {
    const attempt = step.attemptId === null ? null : attempts.get(step.attemptId)
    if (step.state !== 'started' || attempt?.outcome !== 'succeeded' || attempt.resolutionPending || attempt.evidence === null) continue
    for (const observed of parseLeadRunEvidence(attempt.evidence)) {
      const existing = runs.find(run => run.runId === observed.runId)
      assert(!existing || existing.correlationId === observed.correlationId && existing.teamId === observed.teamId)
      if (!existing) runs.push({ correlationId: observed.correlationId, runId: observed.runId, teamId: observed.teamId })
    }
  }
  assert(runs.length <= 64)
  if (source.consent !== null) {
    const consent = source.consent
    assert(consent && Object.keys(consent).sort().join() === ['contractDigest', 'contractRevision', 'policyRevision', 'expiresAt', ...(consent.renewalCardRevision === undefined ? [] : ['renewalCardRevision'])].sort().join())
    assert(contract && consent.contractDigest === contract.digest && consent.contractRevision === contract.revision && consent.policyRevision === contract.policyRevision)
    if (consent.renewalCardRevision !== undefined) assert(Number.isSafeInteger(consent.renewalCardRevision) && cards.some(card => card.type === 'plan' && card.contractDigest === consent.contractDigest && card.revision === consent.renewalCardRevision))
    assert(Number.isSafeInteger(consent.expiresAt) && consent.expiresAt > 0)
  }
  let state: LeadState = structuredClone({ ...source, managementAt: source.managementAt ?? null, stoppedAt: source.stoppedAt ?? null, held: source.held === true, heldUntil: source.heldUntil ?? null, mentionStopOneShot: source.mentionStopOneShot === true, personStopAfterMention: source.personStopAfterMention === true, personStopProcessSeq: source.personStopProcessSeq ?? null, workerApprovals, completedBudgets, policy, contract, budget, cards, runs, steps, attempts, messages, lastPersonSend })
  if (state.phase === 'following') state = retireLeadWorkerApprovals(state)
  state = fenceLeadWorkerDispatch(state)
  return { checkpoint: structuredClone(checkpoint), state }
}
