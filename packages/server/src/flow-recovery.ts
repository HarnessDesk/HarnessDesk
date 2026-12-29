import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  actionSentenceText, checkFlowJson, PLUGIN_ACTION_LIMITS, ARTIFACT_KINDS, artifactIdOf, isPluginJobId, validJobResult, isCeilingLevel, parseClientMessage, WRITER_FEEDBACK_LIMIT,
  type FlowStepEvent, type FlowStepOutput, type AgentEntry, type FlowSeat, type FlowRun, type FlowSeatRecord, type Intent, type SeatRecord,
} from '@harnessdesk/protocol'

import { TAIL_LIMIT } from './evidence/records.js'
import { flowInputDigest, flowOperation, frozenStepInput } from './flow-host-steps.js'

import { compileFlowPolicy, overrideFlowSeats, parseFlowPolicy } from './flow-policy.js'
import { flowRevision, originFromDisk, sourceDigest, PERSON_ADDITION_LIMIT, ROLE_ADDITIONS_LIMIT, REVIEW_AGAIN_RULE, TRIGGER_CLOSURE_CHANGED, type StoredFlowExecution } from './flow-execution.js'
import { findingJournalOf } from './findings/journal.js'
import { publicationOf } from './findings/publication.js'
import { isRevisionName } from './git-revision.js'
import { canonicalRepository } from './git-gateway/record.js'

/**
 * What a run read back at launch may do next, and why not when it may not.
 *
 * Every stored run is validated whole before any of this is asked. A run
 * that cannot be matched to its Goal, its Seats or the state of its last
 * check is kept exactly as it is on disk and shown with the reason; nothing
 * here rewrites an old run's file, and nothing here runs a check again.
 */

export type RecoveryInput = {
  terminal: boolean; goalExists: boolean; goalWritable: boolean
  seatsMapped: boolean; uncertainCheck: boolean
}

export function recoveryOf(input: RecoveryInput): 'history' | 'resume' | string {
  if (input.terminal) return 'history'
  if (!input.goalExists) return 'This run’s Goal is missing. Restore its Goal before continuing.'
  if (!input.goalWritable) return 'This Goal cannot run work. Resolve its migration or start a new Goal.'
  if (!input.seatsMapped) return 'This run’s Seats could not be matched. Its work is kept; start a new run.'
  if (input.uncertainCheck) return 'This check was interrupted. Inspect its effects, then choose Run again.'
  return 'resume'
}

// ------------------------------------------------------------ old runs

type StoredLegacyRun = FlowRun & { readonly version?: 1; readonly room: string }

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string'
/** Who a stop came through: a client or a paired device by the name it gave, or the Lead. */
const stoppedVia = (value: unknown): boolean => object(value) && (value['via'] === 'lead' ||
  (text(value['client']) && value['client'] !== '' && (value['via'] === 'cli' || value['via'] === 'mcp' ||
    (value['via'] === 'phone' && (value['name'] === undefined || text(value['name']))))))
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(text)
/** A branch and the commit it stood on. */
const commitOn = (value: unknown): boolean => object(value) && text(value['branch']) && value['branch'] !== '' && text(value['at']) && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value['at'])
const movedPast = (value: unknown): boolean => object(value) && [value['approved'], value['at']].every((one) => text(one) && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(one))
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const recordedArtifacts = (facts: unknown, references: readonly string[]): boolean => {
  if (facts === undefined) return true
  if (!Array.isArray(facts) || facts.length > references.length || Buffer.byteLength(JSON.stringify(facts)) > 64 * 1024) return false
  const remaining = new Set(references)
  return facts.every(fact => object(fact) && Object.keys(fact).length === 5 &&
    text(fact['reference']) && artifactIdOf(fact['reference']) !== null && remaining.delete(fact['reference']) &&
    text(fact['name']) && fact['name'].length > 0 && fact['name'].length <= 200 && !/[\\/]/.test(fact['name']) &&
    ARTIFACT_KINDS.some(kind => kind === fact['kind']) && integer(fact['size']) && fact['size'] >= 0 &&
    text(fact['sha256']) && /^[a-f0-9]{64}$/.test(fact['sha256']))
}

/** An old run's file, checked whole. Throws with what is wrong; the file itself is never touched. */
export const legacyRunOf = (raw: unknown): StoredLegacyRun => {
  const bad = (why: string): never => { throw new Error(`run data ${why}`) }
  if (!object(raw)) return bad('is not an object')
  if (raw['version'] !== undefined && raw['version'] !== 1) bad('has an unknown version')
  if (!text(raw['id']) || !raw['id']) bad('has no id')
  if (!text(raw['room']) || !raw['room']) bad('names no room')
  const flow = raw['flow']
  if (!object(flow) || !text(flow['name']) || !Array.isArray(flow['roles']) || !Array.isArray(flow['rules']) || !Array.isArray(flow['inputs'])) {
    bad('is missing required fields or has non-array rounds, seats, or record')
  }
  if (!Array.isArray(raw['rounds']) || !Array.isArray(raw['seats']) || !Array.isArray(raw['record'])) {
    bad('is missing required fields or has non-array rounds, seats, or record')
  }
  if (!['running', 'stalled', 'settled', 'stopped'].includes(String(raw['state']))) bad('has an unknown state')
  for (const round of raw['rounds'] as unknown[]) {
    if (!object(round) || !text(round['role']) || !Array.isArray(round['intents']) || !(round['intents'] as unknown[]).every(integer)) {
      bad('has a round it cannot describe')
    }
  }
  for (const seat of raw['seats'] as unknown[]) {
    if (!object(seat) || !text(seat['key']) || !text(seat['role']) || !text(seat['runtime']) || !text(seat['sessionId'])) bad('has a seat it cannot describe')
  }
  return raw as unknown as StoredLegacyRun
}

/**
 * Each old seat, matched to exactly one open Seat kept on the same board with
 * the same conversation. Missing or ambiguous is a refusal, never a guess.
 */
export const legacySeatsMapped = (run: StoredLegacyRun, seats: readonly SeatRecord[]): boolean =>
  run.seats.every((seat: FlowSeatRecord) => seats.filter((record) =>
    record.board === run.room && record.closed === null && !record.restored &&
    record.session.runtime === seat.runtime && record.session.sessionId === seat.sessionId).length === 1)

/** An old run whose current round is a check with a card still open: old storage cannot say whether it ran. */
export const legacyCheckUncertain = (run: StoredLegacyRun, cards: readonly Intent[]): boolean => {
  const round = run.rounds.at(-1)
  if (!round) return false
  const role = run.flow.roles.find((one) => one.id === round.role)
  if (role?.kind !== 'check') return false
  return round.intents.some((id) => {
    const card = cards.find((one) => one.id === id)
    return card === undefined || (card.state !== 'done' && card.state !== 'abandoned')
  })
}

const jobOutcomes = new Set(['succeeded', 'failed', 'interrupted', 'cancelled', 'expired'])
const consentOutcomes = new Set(['yes', 'no', 'expired', 'cancelled', 'refused', 'observed'])
const digestOf = (value: unknown): value is string => text(value) && /^[0-9a-f]{64}$/.test(value)

/** Validate a journal prefix against the frozen policy. A crash may truncate it after any append. */
function validSteps(run: StoredFlowExecution): boolean {
  const { compiled, steps = [], stepProject } = run
  if (compiled.document.format !== 'agents' || !Array.isArray(steps)) return false
  const roles = compiled.document.flow.roles
  const hosts = roles.filter(role => role.kind === 'job' || role.kind === 'consent')
  if (!compiled.pluginSource && compiled.sourceProjectDigest !== undefined) return false
  // A trigger whose provider disappeared at re-freeze records the refusal itself.
  const refused = run.intake && run.state === 'stopped' && run.reason === TRIGGER_CLOSURE_CHANGED &&
    !run.rounds.length && !steps.length && run.operations.every(operation => operation.key === 'start')
  if (hosts.length && !refused && (!object(compiled.providers) || hosts.some(role => !Object.hasOwn(compiled.providers!, role.id)))) return false
  if (!hosts.length && !compiled.pluginSource) return !steps.length && !stepProject
  if (!stepProject || !isAbsolute(stepProject)) return false
  if (compiled.pluginSource) {
    if (compiled.pluginSource.root !== stepProject || !digestOf(compiled.sourceProjectDigest)) return false
    try { parseClientMessage({ id: 1, method: 'flow/preview', params: { root: stepProject, source: '', pluginSource: compiled.pluginSource } }) }
    catch { return false }
  }
  if (compiled.providers !== undefined) {
    if (!object(compiled.providers)) return false
    for (const [id, pin] of Object.entries(compiled.providers)) {
      const role = hosts.find(one => one.id === id)
      if (!role || !object(pin) || pin.plugin !== (role.kind === 'job' ? role.job.plugin : role.consent.plugin) ||
        !text(pin.version) || !digestOf(pin.digest) || pin.sourceDigest !== run.authorization.sourceDigest ||
        !isDeepStrictEqual(pin.pluginSource, compiled.pluginSource)) return false
    }
  }
  // Rebuild the edges used to open the cards. A seed or outside firing has no
  // predecessors, even when an earlier firing completed the same job roles.
  const dependencies = new Map<number, readonly number[]>()
  const cards = run.rounds.flatMap((round, index) => {
    const previous = run.rounds[index - 1]
    const dependsOn = previous && round.cause.startsWith(`after:${previous.n}:`)
      ? round.cause === `after:${previous.n}:${REVIEW_AGAIN_RULE}`
        ? run.reviewAgain?.[String(previous.n)]?.dependsOn ?? [] : previous.cards
      : []
    dependencies.set(round.n, dependsOn)
    return round.cards.map(id => ({ id, dependsOn }))
  })
  const prepared = new Map<string, Extract<FlowStepEvent, { phase: 'prepared' }>>()
  const started = new Map<string, Extract<FlowStepEvent, { phase: 'started' }>>()
  const ended = new Map<string, FlowStepOutput>()
  const spent = new Set<string>()
  const jobs = new Set<string>()
  const ids = new Set<number>()
  let last = 0
  for (const event of steps) {
    const { operation, card, role: id, kind, phase } = event
    const role = hosts.find(one => one.id === id)
    const round = run.rounds.find(one => one.role === id && one.cards.includes(card))
    if (!round || round.cards.length !== 1 || round.seats.length || card < 1 || !role || role.kind !== kind ||
      operation !== flowOperation(run.id, round.n, id) || event.run !== run.id) return false
    if (phase !== 'consent-consumed') {
      if (round.n < last || ended.has(operation)) return false
      last = round.n
    }
    const plan = prepared.get(operation)
    const start = started.get(operation)
    if (phase === 'prepared') {
      const { provider } = event
      const pin = compiled.providers?.[id]
      if (plan || ids.has(card) || !digestOf(event.inputDigest) || event.deadline < 0 ||
        provider.plugin !== (role.kind === 'job' ? role.job.plugin : role.consent.plugin) ||
        !text(provider.version) || !text(provider.digest) || !provider.digest ||
        !isDeepStrictEqual(pin, provider)) return false
      try {
        if (flowInputDigest(frozenStepInput(role, run.vars, cards, dependencies.get(round.n)!, [...ended.values()])) !== event.inputDigest) return false
      } catch { return false }
      ids.add(card)
      prepared.set(operation, event)
    } else if (phase === 'started') {
      if (!plan || start) return false
      if (role.kind === 'job') {
        if (!isPluginJobId(event.jobId) || jobs.has(event.jobId) || event.consentId !== undefined || event.consent !== undefined) return false
        jobs.add(event.jobId)
      } else {
        const fact = event.consent
        const target = hosts.find(one => one.id === role.consent.for)
        if (event.jobId !== undefined || event.consentId !== sourceDigest(JSON.stringify([run.id, operation])) ||
          !fact || target?.kind !== 'job' || fact.plugin !== role.consent.plugin || fact.action !== role.consent.action ||
          fact.target !== target.id || fact.job !== target.job.kind || fact.deadlineAt !== plan.deadline ||
          typeof fact.undoable !== 'boolean' || !Array.isArray(fact.parts) || !Array.isArray(fact.details) ||
          !checkFlowJson(fact.input, id, false, () => {}) || fact.details.length > PLUGIN_ACTION_LIMITS.details ||
          !fact.details.every((row: unknown) => object(row) && text(row['key']) && text(row['label']) && text(row['value']) &&
            (row['full'] === undefined || text(row['full']))) ||
          !fact.parts.every((part: unknown) => object(part) && (text(part['text']) ||
            (text(part['name']) && text(part['value']) && (part['missing'] === undefined || part['missing'] === true)))) ||
          actionSentenceText(fact.parts) !== fact.sentence || Buffer.byteLength(JSON.stringify(fact)) > 3 * PLUGIN_ACTION_LIMITS.shownBytes) return false
      }
      started.set(operation, event)
    } else if (phase === 'consent-consumed') {
      const target = started.get(event.targetOperation)
      if (role.kind !== 'consent' || !start?.consent || event.consentId !== start.consentId ||
        ended.get(operation)?.outcome !== 'yes' || !target?.jobId || spent.has(event.targetOperation) ||
        ended.has(event.targetOperation) || event.targetOperation !== flowOperation(run.id, round.n + 1, role.consent.for) ||
        prepared.get(event.targetOperation)?.inputDigest !== flowInputDigest(start.consent.input)) return false
      spent.add(event.targetOperation)
    } else {
      const output = event.output
      if (output.run !== run.id || output.card !== card || output.role !== id || output.kind !== kind ||
        output.operation !== operation || output.endedAt < 0 || (output.reason !== undefined && !text(output.reason)) ||
        !(kind === 'job' ? jobOutcomes : consentOutcomes).has(output.outcome)) return false
      if (!start && output.outcome !== 'expired' && !(kind === 'consent' && output.outcome === 'refused')) return false
      if (kind === 'job') {
        if (output.jobId !== start?.jobId || output.consentId !== undefined || output.fromNowOn !== undefined ||
          output.artifacts.some((reference: string) => artifactIdOf(reference) === null) ||
          !validJobResult(output.result)) return false
        if ((output.outcome === 'succeeded' || output.outcome === 'failed') &&
          hosts.some(one => one.kind === 'consent' && one.consent.for === id) && !spent.has(operation)) return false
      } else if (output.consentId !== start?.consentId || output.jobId !== undefined || output.artifacts.length ||
        output.artifactFacts !== undefined || output.result !== undefined ||
        (output.fromNowOn !== undefined && (typeof output.fromNowOn !== 'boolean' || output.outcome !== 'yes'))) return false
      ended.set(operation, output)
    }
  }
  for (const round of run.rounds) {
    if (!hosts.some(role => role.id === round.role)) continue
    if (round.seats.length || round.cards.length > 1) return false
    if ((round !== run.rounds.at(-1) || run.state === 'settled') && !ended.has(flowOperation(run.id, round.n, round.role))) return false
  }
  if (run.end?.kind === 'job' || run.end?.kind === 'consent') {
    const end = run.end
    if (![...ended.values()].some(output => output.kind === end.kind && output.card === end.card && output.outcome === end.outcome)) return false
  }
  return true
}

// ------------------------------------------------------------- new runs

const ROUND_STATES = ['opening', 'running', 'waiting-evidence', 'closed']
const OPERATION_KINDS = ['seat', 'turn', 'check', 'round']
const OPERATION_STATES = ['prepared', 'started', 'finished', 'uncertain']
const RUN_STATES = ['running', 'settled', 'stopped', 'stalled']

/**
 * A `flows-v2/` file, validated whole: every field, and the policy re-read
 * from the raw text it kept — never from the file it came from — and held to
 * the document and digest it was started with.
 */
export const executionOf = (raw: unknown): StoredFlowExecution => {
  const bad = (why: string): never => { throw new Error(`flow run ${why}`) }
  if (!object(raw)) return bad('is not an object')
  if (raw['version'] !== 2 && raw['version'] !== 3) bad('has an unknown version')
  if (raw['version'] === 3 ? typeof raw['mentionStopOnce'] !== 'string' || !/^u-[0-9a-f]{64}$/.test(raw['mentionStopOnce']) || raw['state'] !== 'stopped'
    : Object.hasOwn(raw, 'mentionStopOnce')) bad('has an unreadable one-shot stop')
  if (!text(raw['id']) || !raw['id']) bad('has no id')
  if (!text(raw['goal'])) bad('names no Goal')
  if (!RUN_STATES.includes(String(raw['state']))) bad('has an unknown state')
  if (!(raw['reason'] === null || text(raw['reason']))) bad('has an unreadable reason')
  if (raw['stepProject'] !== undefined && (!text(raw['stepProject']) || !raw['stepProject'])) bad('has an unreadable step project')
  if (raw['steps'] !== undefined && (!Array.isArray(raw['steps']) || !raw['steps'].every(event =>
    object(event) && event['run'] === raw['id'] && text(event['operation']) && text(event['role']) && integer(event['card']) &&
    (event['kind'] === 'job' || event['kind'] === 'consent') &&
    (event['phase'] === 'prepared' ? finite(event['deadline']) && object(event['provider']) && text(event['inputDigest']) :
      event['phase'] === 'started' ? text(event['jobId']) || text(event['consentId']) :
      event['phase'] === 'terminal' ? object(event['output']) && event['output']['operation'] === event['operation'] &&
        text(event['output']['outcome']) && texts(event['output']['artifacts']) && finite(event['output']['endedAt']) &&
        recordedArtifacts(event['output']['artifactFacts'], event['output']['artifacts']) :
      event['phase'] === 'consent-consumed' && text(event['consentId']) && text(event['targetOperation']))))) bad('has an unreadable host step')
  if (raw['keptAnswer'] !== undefined) {
    const answer = raw['keptAnswer']
    if (!object(answer) || !integer(answer['card']) || answer['card'] < 1 || !text(answer['seat']) || !answer['seat'] ||
      !text(answer['question']) || !text(answer['answer']) || !finite(answer['at']) ||
      typeof answer['canContinue'] !== 'boolean' || !(answer['refusal'] === null || text(answer['refusal']))) bad('has a kept answer it cannot describe')
  }
  if (raw['attended'] !== undefined && typeof raw['attended'] !== 'boolean') bad('has unreadable attendance')
  // Asks used with `ask_agent`, by seat id: absent on a run that never asked.
  if (raw['asks'] !== undefined && (!object(raw['asks']) ||
    !Object.entries(raw['asks']).every(([seat, used]) => seat !== '' && integer(used) && used >= 0))) bad('has an unreadable ask count')
  if (raw['overrides'] !== undefined) {
    if (!object(raw['overrides'])) bad('has unreadable seat overrides')
    try { parseClientMessage({ id: 1, method: 'flow/preview', params: { root: '', source: '', seats: raw['overrides'] } }) } catch { bad('has unreadable seat overrides') }
  }
  if (!text(raw['source']) || !(raw['sourcePath'] === null || text(raw['sourcePath']))) bad('has no source')
  if (!object(raw['vars']) || !Object.values(raw['vars']).every(text)) bad('has unreadable inputs')
  if (!finite(raw['startedAt']) || !finite(raw['updatedAt'])) bad('has unreadable times')
  if (raw['revision'] !== undefined && raw['revision'] !== null && (!text(raw['revision']) || !/^[0-9a-f]{12}$/.test(raw['revision']))) bad('has an unreadable Flow revision')
  if (raw['continues'] !== undefined && raw['continues'] !== null && (!text(raw['continues']) || !raw['continues'])) bad('has unreadable Run lineage')
  if (raw['independent'] !== undefined && (!Array.isArray(raw['independent']) || !raw['independent'].every(role => text(role) && role !== ''))) bad('has an unreadable independence confirmation')
  if (raw['independentRuntimes'] !== undefined && (!object(raw['independentRuntimes']) ||
    !Object.values(raw['independentRuntimes']).every(texts))) bad('has unreadable runtimes for its independence confirmation')
  if (raw['brief'] !== undefined && raw['brief'] !== null && !text(raw['brief'])) bad('has an unreadable brief')
  if (raw['endedAt'] !== undefined && raw['endedAt'] !== null && !finite(raw['endedAt'])) bad('has an unreadable end time')
  if (raw['currentEndedAt'] !== undefined && raw['currentEndedAt'] !== null && !finite(raw['currentEndedAt'])) bad('has an unreadable current end time')
  if (raw['phoneDonePending'] !== undefined && (raw['phoneDonePending'] !== true || raw['state'] !== 'settled' || !finite(raw['currentEndedAt']))) {
    bad('has an unreadable phone completion alert')
  }
  const end = raw['end']
  if (end !== undefined && end !== null) {
    if (!object(end)) bad('has an unreadable end')
    const cause = end as Record<string, unknown>
    switch (cause['kind']) {
      case 'complete': case 'stalled': break
      case 'job': case 'consent':
        if (!integer(cause['card']) || cause['card'] < 1 || !text(cause['outcome'])) bad('has an unreadable host step end')
        break
      case 'unrouted':
        if (!integer(cause['card']) || cause['card'] < 1 || !text(cause['outcome'])) bad('has an unreadable unrouted end')
        break
      case 'stopped':
        if (cause['by'] !== 'person' && cause['by'] !== 'desk') bad('has an unreadable stop')
        if (cause['via'] !== undefined && (cause['by'] !== 'person' || !stoppedVia(cause['via']))) bad('names who stopped it in a way it cannot describe')
        break
      case 'budget':
        if ((cause['which'] !== 'rounds' && cause['which'] !== 'without-progress') || !integer(cause['used']) || cause['used'] < 0) bad('has an unreadable budget end')
        break
      default: bad('has an unknown end')
    }
  }
  const authorization = raw['authorization']
  if (!object(authorization) || !text(authorization['sourceDigest']) || !text(authorization['commandDigest']) || !finite(authorization['approvedAt'])) {
    bad('has no authorization')
  }
  /* A front-door start is recorded twice over: the authorization says where
     it came from, and the run carries the policy it froze. Either one wrong,
     or the policy gone while the start says front door, and the run is not
     read at all — it never falls back to seating under a weaker policy. */
  const start = (authorization as Record<string, unknown>)['start']
  if (start !== undefined && start !== 'front-door') bad('has an unknown start')
  if (raw['requireHeld'] !== undefined && raw['requireHeld'] !== true) bad('has an unreadable held-seat policy')
  if (raw['starts'] !== undefined && !(object(raw['starts']) && Object.values(raw['starts']).every((one) =>
    object(one) && text(one['model']) && !!one['model'] && (one['effort'] === undefined || text(one['effort']))))) bad('has an unreadable starting model')
  if (start === 'front-door' && raw['requireHeld'] !== true) bad('was started from the front door and no longer says its Seats must hold their ceilings')
  const lead = raw['lead']
  if (lead !== undefined && (!object(lead) || raw['requireHeld'] !== true ||
    !['logicalGoalId', 'contractDigest', 'startId', 'stepId'].every(key => text(lead[key]) && lead[key] !== '') ||
    !/^[a-f0-9]{64}$/.test(String(lead['contractDigest'])) ||
    lead['base'] !== undefined && (!text(lead['base']) || !/^[a-f0-9]{40,64}$/.test(lead['base'])))) bad('has unreadable Lead authority')
  const startedBy = originFromDisk(raw['startedBy'])
  if (startedBy !== undefined && startedBy !== null && (!object(startedBy) || (startedBy['via'] !== 'cli' && startedBy['via'] !== 'mcp' && startedBy['via'] !== 'phone' && startedBy['via'] !== 'browser' && startedBy['via'] !== 'assistant') ||
    !text(startedBy['client']) || !startedBy['client'] ||
    // A paired device's start also says what the device was called and which request it was; neither is ever on another door's stamp.
    (startedBy['via'] === 'phone' || startedBy['via'] === 'browser' || startedBy['via'] === 'assistant'
      ? (startedBy['name'] !== undefined && !text(startedBy['name'])) || (startedBy['request'] !== undefined && (!text(startedBy['request']) || !startedBy['request']))
      : startedBy['name'] !== undefined || startedBy['request'] !== undefined))) bad('names who started it in a way it cannot describe')
  const startedOn = raw['startedOn']
  if (startedOn !== undefined && !commitOn(startedOn)) {
    bad('names where it began in a way it cannot describe')
  }
  const reserving = raw['reserving']
  if (reserving !== undefined && (!object(reserving) || !text(reserving['goal']) || !reserving['goal'] || !integer(reserving['revision']))) {
    bad('names a Goal reservation it cannot describe')
  }
  /* What a front-door run works on: only ever on a front-door start, and a
     head, when there is one, is one complete commit — the one its Seats'
     checkouts are cut from and checked against before any work. */
  const target = raw['target']
  if (target !== undefined) {
    const sha = (value: unknown): boolean => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
    const repository = (value: unknown): boolean => {
      if (typeof value !== 'string') return false
      try { return canonicalRepository(value) === value } catch { return false }
    }
    if (start !== 'front-door' || !object(target) || !['branch', 'pull-request', 'diff', 'working-diff'].includes(String(target['kind'])) ||
      !text(target['label']) || !(target['base'] === null || sha(target['base'])) || !(target['head'] === null || sha(target['head'])) ||
      (target['baseRef'] !== undefined && (typeof target['baseRef'] !== 'string' || !isRevisionName(target['baseRef']))) ||
      (target['repository'] !== undefined && !repository(target['repository'])) ||
      (target['reviewBound'] !== undefined && (target['reviewBound'] !== false || target['kind'] !== 'pull-request')) ||
      ((target['baseRef'] === undefined) !== (target['repository'] === undefined)) ||
      (target['repository'] !== undefined && (target['kind'] !== 'pull-request' || !sha(target['base']) || !sha(target['head']) || !integer(target['pr']) || Number(target['pr']) < 1)) ||
      !(target['pr'] === null || integer(target['pr'])) || typeof target['dirty'] !== 'boolean' ||
      (target['kind'] === 'working-diff') !== (target['head'] === null)) {
      bad('names a start target it cannot describe')
    }
  }
  if (!object(raw['operationTimes'])) bad('has unreadable operation times')
  for (const time of Object.values(raw['operationTimes'] as Record<string, unknown>)) {
    if (!object(time) || !finite(time['preparedAt']) || !(time['startedAt'] === null || finite(time['startedAt'])) ||
      !(time['finishedAt'] === null || finite(time['finishedAt']))) bad('has unreadable operation times')
  }
  if (!Array.isArray(raw['rounds'])) bad('has no rounds')
  const numbers = new Set<number>()
  for (const round of raw['rounds'] as unknown[]) {
    if (!object(round) || !integer(round['n']) || numbers.has(round['n'] as number) || !text(round['role']) ||
      !Array.isArray(round['cards']) || !(round['cards'] as unknown[]).every(integer) || !texts(round['seats']) ||
      !texts(round['evidence']) || !ROUND_STATES.includes(String(round['state'])) || !text(round['cause']) ||
      (round['pullRequestWait'] !== undefined && (!integer(round['pullRequestWait']) || round['pullRequestWait'] < 1)) ||
      (round['personRequested'] !== undefined && (!integer(round['personRequested']) || round['personRequested'] < 1 || round['personRequested'] > Number(round['n']))) ||
      (round['inPlace'] !== undefined && !commitOn(round['inPlace'])) ||
      (round['unreviewed'] !== undefined && !movedPast(round['unreviewed']))) bad('has a round it cannot describe')
    numbers.add((round as { n: number }).n)
  }
  const additions = raw['personAdditions']
  if (additions !== undefined) {
    const rounds = new Map((raw['rounds'] as { n: number; role: string }[]).map(round => [round.n, round.role]))
    if (!object(additions) || !Object.entries(additions).every(([role, entries]) =>
      Array.isArray(entries) && entries.length > 0 && entries.every(entry =>
        object(entry) && integer(entry['round']) && rounds.get(entry['round']) === role &&
        text(entry['text']) && entry['text'].trim() && entry['text'].length <= PERSON_ADDITION_LIMIT) &&
      entries.map(entry => entry.text).join('\n\n').length <= ROLE_ADDITIONS_LIMIT)) bad('has unreadable additions from the person')
  }
  if (!Array.isArray(raw['operations'])) bad('has no operations')
  const keys = new Set<string>()
  for (const operation of raw['operations'] as unknown[]) {
    if (!object(operation) || !text(operation['key']) || keys.has(operation['key'] as string) || !OPERATION_KINDS.includes(String(operation['kind'])) ||
      !OPERATION_STATES.includes(String(operation['state'])) || !(operation['card'] === null || integer(operation['card'])) ||
      !(operation['seat'] === null || text(operation['seat']))) bad('has an operation it cannot describe')
    keys.add((operation as { key: string }).key)
  }
  if (raw['checkPlans'] !== undefined) {
    if (!object(raw['checkPlans'])) bad('has unreadable check plans')
    for (const [round, plan] of Object.entries(raw['checkPlans'] as Record<string, unknown>)) {
      if (!/^[1-9][0-9]*$/.test(round) || !object(plan) || !text(plan['context']) || !(plan['refused'] === null || text(plan['refused'])) ||
        !Array.isArray(plan['targets']) || !(plan['targets'] as unknown[]).every((target) =>
          object(target) && text(target['cwd']) && (target['at'] === null || text(target['at'])))) bad('has a check plan it cannot describe')
    }
  }
  if (raw['checkCompletions'] !== undefined) {
    if (!object(raw['checkCompletions'])) bad('has unreadable check completions')
    for (const [key, result] of Object.entries(raw['checkCompletions'] as Record<string, unknown>)) {
      const operation = (raw['operations'] as { key: string; kind: string; state: string; card: number | null }[]).find((one) => one.key === key)
      if (!operation || operation.kind !== 'check' || operation.state !== 'finished' || operation.card === null ||
        !object(result) || !text(result['outcome']) || typeof result['tail'] !== 'string' || result['tail'].length > 400 ||
        (result['handoff'] !== undefined && (typeof result['handoff'] !== 'string' || result['handoff'].length > TAIL_LIMIT))) bad('has a check completion it cannot describe')
    }
  }
  if (raw['seatPlans'] !== undefined) {
    if (!object(raw['seatPlans'])) bad('has unreadable seat plans')
    for (const [round, plan] of Object.entries(raw['seatPlans'] as Record<string, unknown>)) {
      if (!/^[1-9][0-9]*$/.test(round) || !object(plan) || !(plan['base'] === null || text(plan['base'])) || !Array.isArray(plan['handed']) ||
        !(plan['handed'] as unknown[]).every((one) => object(one) && integer(one['card']) && text(one['at']) &&
          (one['branch'] === null || text(one['branch'])) && text(one['cwd']))) bad('has a seat plan it cannot describe')
    }
  }
  if (raw['reviewPackets'] !== undefined) {
    if (!object(raw['reviewPackets'])) bad('has unreadable review packets')
    for (const [round, pin] of Object.entries(raw['reviewPackets'] as Record<string, unknown>)) {
      if (!/^[1-9][0-9]*$/.test(round) || !object(pin) || !text(pin['text']) || !Array.isArray(pin['pinned']) ||
        !(pin['pinned'] as unknown[]).every((one) => object(one) && text(one['cwd']) && text(one['at']))) bad('has a review packet it cannot describe')
      // Absent on a packet pinned before repair leads existed; that packet still renders its text as it always did.
      const packet = pin as Record<string, unknown>
      if (packet['leads'] !== undefined && (!Array.isArray(packet['leads']) || !(packet['leads'] as unknown[]).every((one) =>
        object(one) && text(one['series']) && text(one['from']) && text(one['to']) && texts(one['claimed']) && texts(one['unresolved']))))
        bad('has a repair lead it cannot describe')
    }
  }
  if (raw['findings'] !== undefined) {
    const findings = raw['findings'] as Record<string, unknown>
    if (!object(findings) || findings['version'] !== 1 || !object(findings['budget']) || !integer((findings['budget'] as Record<string, unknown>)['rounds']) ||
      !integer((findings['budget'] as Record<string, unknown>)['withoutProgress']) || !Array.isArray(findings['closedRounds']) ||
      !(findings['closedRounds'] as unknown[]).every(integer) || !integer(findings['idleRounds']) || !texts(findings['progress']) ||
      !Array.isArray(findings['series']) || !(findings['stopped'] === null || object(findings['stopped'])) ||
      !(findings['extraRound'] === null || object(findings['extraRound'])) || !Array.isArray(findings['overrides']) ||
      // Absent on a run saved before this field existed; that run keeps its old behaviour, per phase 7 decision 7.
      !(findings['lastDecision'] === undefined || findings['lastDecision'] === null || object(findings['lastDecision'])))
      bad('has findings bookkeeping it cannot describe')
    for (const series of findings['series'] as unknown[]) {
      if (!object(series) || !text(series['id']) || !text(series['role']) || !object(series['checkout']) ||
        !(series['reviewedAt'] === null || text(series['reviewedAt'])) || !Array.isArray(series['reviewRounds']) ||
        !texts(series['initial']) || !texts(series['exceptions']) || !texts(series['pending'])) bad('has a review series it cannot describe')
    }
    const stopped = findings['stopped']
    if (object(stopped) && stopped['budget'] !== undefined) {
      const budget = stopped['budget']
      if (!object(budget) || (budget['which'] !== 'rounds' && budget['which'] !== 'without-progress') ||
        !integer(budget['used']) || budget['used'] < 0) bad('has an unreadable loop budget stop')
    }
  }
  if (raw['publication'] !== undefined) {
    try {
      publicationOf(raw['publication'])
    } catch (error) {
      bad(error instanceof Error ? error.message : String(error))
    }
  }
  if (raw['findingOps'] !== undefined) {
    try {
      findingJournalOf(raw['findingOps'])
    } catch (error) {
      bad(error instanceof Error ? error.message : String(error))
    }
  }
  if (raw['intake'] !== undefined) {
    const intake = raw['intake']
    const again = object(intake) ? intake['again'] : undefined
    if (!object(intake) || !text(intake['key']) || !/^[0-9a-f]{64}$/.test(String(intake['key'])) || !text(intake['trigger']) ||
      !text(intake['closureDigest']) || typeof intake['dispatchHeld'] !== 'boolean' ||
      !(intake['holdGeneration'] === undefined || (integer(intake['holdGeneration']) && intake['holdGeneration'] >= 0)) ||
      !(intake['supersessionKey'] === undefined || (text(intake['supersessionKey']) && /^[0-9a-f]{64}$/.test(String(intake['supersessionKey'])))) ||
      !(intake['supersededThrough'] === undefined || (integer(intake['supersededThrough']) && intake['supersededThrough'] >= 0)) ||
      !(again === null || (object(again) && text(again['role']) && text(again['title'])))) bad('has trigger bookkeeping it cannot describe')
  }
  // Carry-on's replacement journal and the Seat lineage it leaves (§9.2).
  const replacing = raw['replacing']
  if (replacing !== undefined && (!object(replacing) || !Object.entries(replacing).every(([key, entry]) => keys.has(key) && object(entry) &&
    text(entry['from']) && (entry['card'] === null || integer(entry['card'])) &&
    (entry['lane'] === undefined || entry['lane'] === null || text(entry['lane']))))) bad('has a Seat replacement it cannot describe')
  const replaced = raw['replaced']
  if (replaced !== undefined && (!object(replaced) || !Object.values(replaced).every((from) => text(from)))) bad('has a Seat lineage it cannot describe')
  // A person's "Review again", by the person round it set aside: that round's own card, and the review it repeats.
  const reviewAgain = raw['reviewAgain']
  if (reviewAgain !== undefined && (!object(reviewAgain) || !Object.entries(reviewAgain).every(([round, entry]) => {
    if (!/^[1-9][0-9]*$/.test(round) || !object(entry) || !integer(entry['card']) || entry['card'] < 1) return false
    const owner = (raw['rounds'] as { n: number; cards: number[] }[]).find((one) => one.n === Number(round))
    const then = entry['then']
    const follow = entry['follow']
    if (follow !== undefined && (!texts(follow) || new Set(follow).size !== follow.length ||
      follow.some(role => !role || (object(then) && role === then['role'])))) return false
    const revision = entry['revision']
    if (revision !== undefined) {
      if (!object(revision) || !text(revision['feedback']) || !revision['feedback'].trim() || revision['feedback'].length > WRITER_FEEDBACK_LIMIT ||
        !text(revision['reviewer']) || !revision['reviewer']) return false
      const from = revision['from']
      if (!object(from) || !integer(from['card']) || !text(from['at']) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(from['at']) ||
        !text(from['cwd']) || !isAbsolute(from['cwd']) || !(from['branch'] === null || text(from['branch'])) ||
        !Array.isArray(entry['dependsOn']) || entry['dependsOn'].length !== 1 || entry['dependsOn'][0] !== from['card']) return false
    }
    return !!owner && owner.cards.includes(entry['card'] as number) &&
      Array.isArray(entry['dependsOn']) && (entry['dependsOn'] as unknown[]).every((card) => integer(card) && card >= 1) && texts(entry['evidence']) &&
      object(then) && text(then['role']) && !!then['role'] && text(then['title']) &&
      (then['detail'] === undefined || then['detail'] === null || text(then['detail'])) &&
      (then['files'] === undefined || texts(then['files'])) && (then['split'] === undefined || text(then['split']))
  }))) bad('has a review sent back that it cannot describe')
  for (const round of raw['rounds'] as { personRequested?: number }[]) {
    if (round.personRequested !== undefined && (!object(reviewAgain) || !Object.hasOwn(reviewAgain, String(round.personRequested)))) {
      bad('names a person request it cannot describe')
    }
  }
  const compiled = raw['compiled']
  if (!object(compiled) || !Array.isArray(compiled['bindings']) || !Array.isArray(compiled['problems'])) bad('has no compiled policy')
  for (const binding of (compiled as { bindings: unknown[] }).bindings) {
    if (!object(binding) || !text(binding['role']) || !integer(binding['index']) || !object(binding['agent']) || !text(binding['digest']) ||
      !Array.isArray(binding['seats']) || !text(binding['grant']) || !isCeilingLevel(binding['grant'])) bad('has a binding it cannot describe')
  }
  if (raw['legacyRun'] !== null) {
    legacyRunOf(raw['legacyRun'])
    if (raw['stepProject'] !== undefined || raw['steps'] !== undefined) bad('has a host step on a legacy run')
    return { ...raw, version: 2 } as unknown as StoredFlowExecution
  }
  const reparsed = parseFlowPolicy(raw['source'] as string)
  if (!reparsed.document || reparsed.document.format !== 'agents') bad('source is no longer an Agent flow')
  {
    // Older runs omit override metadata; their bindings must still agree
    // with the file's seats. Missing metadata cannot conceal an override.
    const overrides = (raw['overrides'] ?? {}) as Record<string, readonly FlowSeat[]>
    const effective = overrideFlowSeats(reparsed.document!, overrides)
    if (effective.problems.some(one => one.level === 'error')) bad('has invalid seat overrides')
    const held = compiled as unknown as StoredFlowExecution['compiled']
    const agents: AgentEntry[] = held.bindings.map(binding => ({ id: binding.agent.id, definition: binding.agent, digest: binding.digest, origin: binding.origin, path: '', problems: [], shadows: [] }))
    const expected = compileFlowPolicy(reparsed.document!, agents, [], overrides)
    if (JSON.stringify(expected.bindings) !== JSON.stringify(held.bindings)) bad('seat overrides do not match its frozen bindings')
  }
  const requestedBase = reparsed.document!.format === 'agents' ? reparsed.document!.flow.base : undefined
  const pin = raw['base']
  const baseRoot = raw['baseRoot']
  const fetching = (raw['operations'] as { key: string; kind: string; state: string; card: unknown; seat: unknown }[]).find((op) => op.key === 'fetch-base')
  const pendingFetch = fetching && ['started', 'uncertain'].includes(fetching.state) && !keys.has('start') && (raw['rounds'] as unknown[]).length === 0
  if (baseRoot !== undefined && (!text(baseRoot) || !baseRoot || !requestedBase || !fetching)) bad('has a base fetch it cannot describe')
  if (fetching && (baseRoot === undefined || fetching.kind !== 'round' || fetching.card !== null || fetching.seat !== null ||
    !['started', 'finished', 'uncertain'].includes(fetching.state) || (fetching.state === 'finished' && pin === undefined) ||
    (pin === undefined && !pendingFetch))) bad('has a base fetch it cannot describe')
  // A trigger whose closure was refused never fetched or opened a round. Every run that could dispatch must retain its pin.
  const neverStarted = raw['state'] === 'stopped' && (raw['rounds'] as unknown[]).length === 0
  if (requestedBase && !(pin === undefined && (neverStarted || pendingFetch))) {
    if (!object(pin) || pin['remote'] !== requestedBase.remote || pin['branch'] !== requestedBase.branch ||
      typeof pin['at'] !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(pin['at'])) bad('has a remote base it cannot describe')
  }
  if (pin !== undefined && (!requestedBase || target !== undefined || reserving !== undefined)) bad('has a remote base that conflicts with its start')
  if (JSON.stringify(reparsed.document) !== JSON.stringify(raw['document']) || JSON.stringify((compiled as { document: unknown }).document) !== JSON.stringify(raw['document'])) {
    bad('document does not match the text it was started from')
  }
  if ((authorization as { sourceDigest: string }).sourceDigest !== sourceDigest(raw['source'] as string)) bad('source does not match its authorization')
  // The way back to a person's step names each of the Flow's own roles once, however many it has.
  const roles = new Set(reparsed.document!.flow.roles.map(role => role.id))
  if (Object.values((reviewAgain ?? {}) as Record<string, { follow?: string[] }>).some(entry => entry.follow?.some(role => !roles.has(role)))) {
    bad('has a review sent back that it cannot describe')
  }
  if (raw['revision'] !== undefined && raw['revision'] !== null && raw['revision'] !== flowRevision(reparsed.document!)) bad('Flow revision does not match its document')
  if (raw['brief'] !== undefined) {
    const flow = reparsed.document!.flow
    const brief = flow.inputs.some((input) => input.id === 'brief') ? (raw['vars'] as Record<string, string>)['brief'] ?? '' : null
    if (raw['brief'] !== brief) bad('brief does not match its frozen input')
  }
  const selected = (compiled as unknown as StoredFlowExecution['compiled']).pluginSource
  const run = { ...raw, version: 2, ...(startedBy ? { startedBy } : {}), ...(selected && raw['stepProject'] === undefined ? { stepProject: selected.root } : {}) } as unknown as StoredFlowExecution
  if (!validSteps(run)) bad('has an inconsistent host step journal')
  return run
}
