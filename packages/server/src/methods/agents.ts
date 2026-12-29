import { basename, dirname, isAbsolute, join } from 'node:path'

import { digestOf } from '@harnessdesk/agent-inventory'

import {
  AGENT_DESCRIPTION_LIMIT,
  AGENT_NAME_LIMIT,
  BriefNotHandedOverError,
  isCeilingLevel,
  isNarrowed,
  OptionRefusedError,
  isSignInRefusal,
  leftToChoose,
  parseGrant,
  SeatRefusedError,
  UNREADABLE_GRANT,
  type AgentDefinition,
  type AgentEntry,
  type AgentOrigin,
  type AgentRuntime,
  type CapabilityGrant,
  type CeilingLevel,
  type FlowSeat,
  type HostMethods,
  type MachineSeating,
  type ModelInfo,
  type RuntimeHealth,
  type SeatPlan,
  type SeatStarts,
  type SeatGrant,
  type SeatId,
  type SeatLeft,
  type SeatRecord,
  type SessionAttachmentReceipt,
  type SessionAttachments,
  type UsageReport,
  type WorkspaceFolderBinding,
  runtimeId,
  sessionId as makeSessionId,
} from '@harnessdesk/protocol'
import { receiptFrom, type AttachmentSubject, type PreparedAttachments } from '../attachments/plane.js'

import { ceilingEdit, parseAgentDefinition } from '../agent-def.js'
import { incarnationOf } from '../evidence/seen.js'
import { grantedSession } from '../grants/settings.js'
import type { SeatedAs } from '../registry.js'
import {
  agentIdOf,
  agentSource,
  copyAgentFolder,
  createAgentFolder,
  projectAgentDir,
  projectAgentFolder,
  readAgentSource,
  rollbackCreatedAgent,
  userAgentFolder,
} from '../agent-files.js'
import { isReservedId, reservedIdText } from '../agent-seating-file.js'
import { HeldRefusal, keepHeldSeat } from '../ceilings/held-seat.js'
import type { SeatHold } from '../ceilings/hold.js'
import { unattendedPolicy, unheldPolicy } from '../ceilings/policy.js'
import { modelLimitsOf } from '../usage/limit-reading.js'
import {
  agentOrder,
  blockedPlan,
  candidateOf,
  ceilingWithin,
  chooseSeat,
  describeSeat,
  differencesOf,
  effortWord,
  explainRefusal,
  grantOf,
  leftOnFailure,
  passedFor,
  planSeats,
  sentenceOf,
  standingOf,
  type CeilingNeed,
  type PassedOver,
  type SeatOffer,
  type SeatWords,
  startingSeat,
} from '../agent-seating.js'
import { AGENT_FILE_LIMIT, PROJECT_AGENT_DIR } from '../agents.js'
import { sameSeat } from '../flow.js'
import { readRuntimeAccount } from '../account-reads.js'
import type { OpenedSeat } from '../host.js'
import { knownAgent } from '../installs/known-agents.js'
import { SEAT_READ_DEADLINE_MS, within } from '../seat-reads.js'
import type { HostContext, MethodsUnder } from './context.js'
import { CONFINE_DEADLINE_MS, verifyAgentProject, verifyWorkspaceSelection, workspaceActionPath } from '../workspace.js'

/**
 * The Agent roster, read — and one Agent, seated.
 *
 * The roster reads, seating chooses this machine's seats, and four file verbs
 * create or copy a folder, move one to the Trash, or reveal its file. Editing
 * what an Agent says still belongs only to the editor plane.
 *
 * Neither read verb catches. A directory of this machine's roster that exists
 * and cannot be read fails the call, naming the path and the reason, because a
 * person can act on that and cannot act on a roster that is quietly empty.
 * Nothing in a project fails it — a project arrives in a clone — and neither
 * does one `AGENT.md` that cannot be read or parsed: each arrives as an entry
 * with no definition and a problem saying why, and goes out as it came.
 */
export const agentMethods = {
  'agent/list': async (ctx, params) => ctx.agents.list(await projectOf(ctx, params.project, params.expectedFolder)),
  'agent/read': async (ctx, params) => ctx.agents.read(params.id, await projectOf(ctx, params.project, params.expectedFolder)),

  /**
   * Which seat each Agent would take here, and why not the others, opening
   * nothing. The desk is read once for every runtime any of them names — the
   * same reads, and the same deadline, as a real seating — so a menu listing
   * ten Agents asks each runtime once, not ten times.
   *
   * "Opens nothing" means no conversation, for any Agent named here, and
   * names none either. It does not mean nothing runs: first startup is
   * joined within its deadline before preflight, just as in Flow preview.
   * Later idle observations stay passive.
   */
  'agent/seat/dry': async (ctx, params) => {
    const roster = await ctx.agents.list(await projectOf(ctx, params.project, params.expectedFolder, params.intent))
    const machine = await ctx.seating.read()
    const unheld = unheldPolicy(ctx.state.state.preferences)
    const ids = params.ids ?? roster.map((one) => one.id)
    const weighed = ids.map((id): Weighed => {
      const entry = roster.find((one) => one.id === id)
      if (!entry) return { plan: blockedPlan(id, `No Agent called “${id}”.`) }
      if (!entry.definition || entry.digest === null) return { plan: blockedPlan(entry, unusable(entry)) }
      return {
        entry,
        list: candidatesFor(entry.definition, machine),
        definition: entry.definition,
        need: { level: ceilingWithin(entry.definition.ceiling, grantOf(undefined)), unheld },
      }
    })
    // Every runtime either list names, read once: the Agent's own list is only weighed beside this Mac's.
    const candidates = weighed.flatMap((one) => ('list' in one ? [...('seats' in one.list ? one.list.seats : []), ...one.definition.prefer] : []))
    await Promise.all([...new Set(candidates.map(candidate => candidate.runtime))].map(async id => {
      const runtime = ctx.runtimes.get(id)
      if (runtime) await ctx.runtimes.prepareIntent?.(runtime).catch(() => {})
    }))
    const desk = await readDesk(ctx, candidates, { background: params.intent !== 'start' })
    const words = wordsFor(ctx, desk.catalogues, desk.registryNames)
    await verifyWorkspaceSelection(params.expectedFolder, params.intent === 'start' ? CONFINE_DEADLINE_MS : undefined)
    return weighed.map((one): SeatPlan => {
      if ('plan' in one) return one.plan
      const offers = nativeServerOffers(ctx, one.definition, desk.offers)
      const own = () => planSeats(one.entry, one.definition.prefer, offers, words, 'prefer', one.need).candidates
      if ('refused' in one.list) return { ...blockedPlan(one.entry, one.list.refused, 'machine'), own: own() }
      if (one.list.from === 'machine') {
        return { ...planSeats(one.entry, one.list.seats, offers, words, 'machine', one.need), own: own() }
      }
      return planSeats(one.entry, one.list.seats, offers, words, 'prefer', one.need)
    })
  },

  /**
   * Opens a conversation as an Agent, or refuses and leaves nothing open.
   *
   * Refuse, never substitute: a review signed by a model that did not write it
   * is worse than no review. So what can be known before a conversation exists
   * — installed, working, signed in, unspent, offering the model — is checked
   * before one is opened, and what only an open conversation can say is read
   * back from it and compared with what was asked. A seat that will not open,
   * or opens running anything else, is discarded and passed over, and the next
   * candidate the Agent named is tried — exactly as a candidate found wanting
   * before opening is. The next candidate is one the Agent asked for, so trying
   * it substitutes nothing; and whether a fact came to light before opening or
   * after must not decide whether the seating goes on. Only when every
   * candidate has failed is the call refused, with one list: every candidate,
   * and why.
   *
   * Discarded is the host's word (`HostContext['seats']['discard']`): closed,
   * deleted where its runtime keeps it, and forgotten by the desk — unless
   * somebody used it while it was open, and then left as it is, the handle
   * they are using it on included. What each was left as is said on its line.
   *
   * One seat at a time. A seat that is not kept is discarded by the host before
   * the next is opened, so one seating never holds two conversations open at
   * once — one somebody took up meanwhile is theirs, not the seating's; the
   * most it can open is the length of `prefer`.
   *
   * The brief goes over once, as the standing order, through the same order
   * path a flow's seats are given theirs by. Re-sending it every turn would pay
   * for it every turn and say nothing new. A seat whose brief could not be
   * handed over is closed and the call fails there, not down the list: the
   * brief may have reached that conversation although the handing-over failed,
   * and trying another seat could leave two at work on it. Only once the brief
   * is over is the conversation recorded as the Agent and the brief it was
   * handed — a conversation whose brief never arrived was not handed one.
   *
   * The order ends with the rule of the permission the seat holds: the narrower
   * of the Agent's ceiling and the call's grant, and the grant is `read` when
   * the call makes none, because seating has no step to grant anything more.
   * It is the flow's own sentence for that permission (`agentOrder`), and it is
   * recorded beside the Agent. Told, not enforced — which is also all a flow
   * seat's permission is until the tool surface holds seats to it.
   */
  'agent/seat': async (ctx, params) => {
    const result = await seatAgent(ctx, params, { board: null, role: null })
    // What seating hands back is the registry's own copy, which keeps whatever grant the agent echoed in its settings: a window
    // is given the grant its seat gives it, as everywhere a conversation is read.
    return grantedSession(result.session, ctx.grants.view)
  },

  'agent/seating/read': (ctx) => ctx.seating.read(),

  'agent/seating/set': async (ctx, params) => {
    const changedElsewhere =
      "This Agent's seats on this Mac changed in another window; nothing was saved. The page now shows the current seats."
    const { seating, wrote } = await ctx.seating.set(
      params.id,
      params.seats,
      params.expected === undefined
        ? {}
        : { refuseIfDifferent: { expected: params.expected, message: changedElsewhere } },
    )
    // Every plan drawn before a write is stale, in every window: each write is
    // told, once, and nothing else is — a set that changes nothing must not
    // send every window back to re-read a file that did not change. Whether it
    // wrote is `set()`'s to say, from inside the queue that orders the writes.
    // A reading taken here before queueing could not tell two sets racing
    // (codex to claude, and back) from one, and told every window only of the
    // first — a window re-reading on it stayed on claude.
    if (wrote) ctx.push({ method: 'agent/changed', params: { project: null, revision: seating.revision } })
    return seating
  },

  /**
   * *Save as an Agent*: writes a new folder and its `AGENT.md`, to this
   * machine or to a project, and answers the entry the roster now lists for
   * it.
   *
   * `seat` is the seat the conversation this is saved from is on. Saved to
   * this machine it is written as the Agent's own `prefer`. Saved to a
   * project, `prefer` names only the seat's runtime — a committed model name
   * breaks the Agent on every machine but its author's — and the exact seat
   * is kept instead in this machine's `seating.json`, which replaces
   * `prefer` here and never merges with it.
   *
   * Refuses rather than write anything broken or invisible, each check
   * before anything is written: what is written must parse back as an Agent,
   * so a name or field the parser would refuse is caught here and not only
   * once the roster is asked to find what was just written; a copy that
   * would already be shadowed the moment it lands — a project's own Agent of
   * this name, when saving to this machine — is refused in the same words
   * `agent/copy` uses for the same mistake; and when an exact seat must be
   * kept in `seating.json`, that file is read first, so a file nobody can
   * read refuses the call before the folder is even made. If keeping the
   * seat still fails after the folder was made, the folder — made
   * exclusively by this call, so it is this call's alone — is removed and
   * the failure is rethrown, rather than left behind minus the seat it
   * promised.
   */
  'agent/create': async (ctx, params) => {
    if (params.name.length > AGENT_NAME_LIMIT) {
      throw new Error(`An Agent's name may have at most ${AGENT_NAME_LIMIT} characters, not ${params.name.length}.`)
    }
    if (params.description !== undefined && params.description.length > AGENT_DESCRIPTION_LIMIT) {
      throw new Error(
        `An Agent's description may have at most ${AGENT_DESCRIPTION_LIMIT} characters, not ${params.description.length}.`,
      )
    }
    const id = agentIdOf(params.name)
    if (!id) throw new Error(`“${params.name}” leaves nothing to name a folder by — use letters or digits.`)
    if (isReservedId(id)) throw new Error(reservedIdText(id))
    const project = await projectOf(ctx, params.project, params.expectedFolder)
    // Committed, a model name breaks the Agent on every other machine: the project names the runtime, this Mac keeps the seat.
    const bare: FlowSeat = { runtime: params.seat.runtime }
    const exact = exactSeat(params.seat)
    const prefer = params.to === 'project' ? [bare] : [params.seat]
    const source = agentSource({
      name: params.name,
      description: params.description ?? null,
      ceiling: params.ceiling,
      prefer,
    })
    if (Buffer.byteLength(source, 'utf8') > AGENT_FILE_LIMIT) {
      throw new Error(
        `“${params.name}” is too large to read back as saved: an Agent file may be at most ${AGENT_FILE_LIMIT / 1024} KiB.`,
      )
    }
    // What is written must read back — a refusal here, not the confusing one
    // `found()` would give once the roster is asked to find what cannot parse.
    const parsed = parseAgentDefinition(source, id)
    const unreadable = parsed.problems.find((one) => one.level === 'error')
    if (unreadable) throw new Error(`“${params.name}” cannot be saved: ${unreadable.at} — ${unreadable.text}`)
    const mismatched = parsed.agent
      ? savedFieldMismatch(parsed.agent, params.name, params.description ?? null, params.ceiling, prefer)
      : 'definition'
    if (mismatched) {
      throw new Error(`“${params.name}” cannot be saved because its ${mismatched} does not read back exactly as given.`)
    }
    // A copy that would arrive already shadowed is invisible from the moment
    // it is written. Refused here, in `agent/copy`'s own words for the same mistake.
    const shadowedBy = await ctx.agents.read(id, project)
    if (shadowedBy && RANK[shadowedBy.origin] < RANK[params.to]) {
      throw new Error(shadowedText(params.to, shadowedBy.origin, id))
    }
    const machine = await ctx.seating.read()
    const kept = machine.entries.find((one) => one.id === id)
    // `seating.json` is keyed by id alone, so a kept entry seats every Agent
    // of this id — a built-in or a user Agent of the same name, in every
    // other project, included. Writing over it here would silently retarget
    // them; leaving it in place would silently win over the `prefer` being
    // written now. The one case that is neither is a project Save whose exact
    // seat already reads as the entry kept there: `set()` below then writes
    // nothing, so nothing is retargeted and nothing is overridden.
    const onlyKeptSeat = kept?.seats.length === 1 ? kept.seats[0] : undefined
    const keptMatchesExact =
      params.to === 'project' && exact && onlyKeptSeat !== undefined && sameSeat(onlyKeptSeat, params.seat)
    // Said once, reused at the write below: a different window's set for
    // this id, landing after this read and before that write, is refused in
    // the very words this check would have refused with, had it read that
    // window's answer instead of this one.
    const alreadySeatedText = `This Mac already has seats for “${id}”, and they would win over the one you are saving. Change or clear them on its page first, or pick another name.`
    if (kept && !keptMatchesExact) {
      throw new Error(alreadySeatedText)
    }
    // This machine's seats must be readable before anything is written, when
    // an exact seat would need to be kept there.
    if (params.to === 'project' && exact) {
      const broken = machine.problems.find((one) => one.id === null)
      if (broken) {
        throw new Error(
          `This machine's seats in ${machine.path} cannot be read, so “${params.name}”’s seat could not be kept there: ${broken.text}`,
        )
      }
    }
    // Last check before the write: a refused call never makes a project's
    // `.harnessdesk/agents`, and the path walk is as fresh as it can be.
    await verifyWorkspaceSelection(params.expectedFolder)
    const root = await rootOf(ctx, params.to, project)
    await verifyWorkspaceSelection(params.expectedFolder)
    const created = await createAgentFolder(root, id, source, params.expectedFolder)
    if (params.to === 'project' && exact) {
      try {
        // Decided again here, inside `set()`'s own write queue, against
        // whatever the file holds the instant before this write — not the
        // `machine` read all the way back at the top of this call, which
        // another window's set landing in the gap since could have made
        // stale. This call's own folder and path walk stay sound either way;
        // only its choice of seat might no longer be.
        const { seating, wrote } = await ctx.seating.set(id, [params.seat], { refuseIfDifferent: alreadySeatedText })
        if (wrote) ctx.push({ method: 'agent/changed', params: { project: null, revision: seating.revision } })
      } catch (error) {
        const left = await rollbackCreatedAgent(created, project ?? '')
        if (left) {
          throw new Error(`${messageOf(error)} The Agent folder was left in place because ${left}.`)
        }
        throw error
      }
    }
    ctx.push({ method: 'agent/changed', params: { project: params.to === 'project' ? (project ?? null) : null } })
    return found(await ctx.agents.read(id, project), { id, origin: params.to, path: created.path })
  },

  'agent/ceiling/preview': async (ctx, params) => {
    const { path, folder } = await updatable(ctx, params)
    const source = await readAgentSource(join(folder, 'AGENT.md'))
    const edit = ceilingEdit(source, params.level)
    if ('refused' in edit) throw new Error(`${path} cannot be updated: ${edit.refused}.`)
    return { path, digest: digestOf(source), line: edit.line, before: edit.before, after: edit.after, diff: edit.diff }
  },

  'agent/ceiling/write': async (ctx, params) => {
    const { path, project } = await updatable(ctx, params)
    // The one writer of Agent files: its queue, its unfinished-save refusal, its synced compare-then-rename.
    await ctx.authoring.rewriteAgent({ origin: params.origin, id: params.id, ...(project ? { root: project } : {}) }, (source) => {
      if (digestOf(source) !== params.digest) throw new Error(staleUpdate(path))
      const edit = ceilingEdit(source, params.level)
      if ('refused' in edit) throw new Error(`${path} cannot be updated: ${edit.refused}.`)
      return edit.next
    }, staleUpdate(path), params.expectedFolder)
    ctx.push({ method: 'agent/changed', params: { project: params.origin === 'project' ? (project ?? null) : null } })
    return found(await ctx.agents.read(params.id, project), { id: params.id, origin: params.origin, path })
  },

  /**
   * *Customize…*: copies the Agent found at `from` to this machine or to a
   * project, where the copy shadows it, and answers the copy's entry.
   * Refused where the copy would itself be shadowed by what it copies — a
   * copy is only worth making where it comes first.
   */
  'agent/copy': async (ctx, params) => {
    const project = await projectOf(ctx, params.project, params.expectedFolder)
    const entry = await ctx.agents.read(params.id, project)
    if (!entry) throw new Error(`There is no ${originAgent(params.from)} Agent called “${params.id}” to copy.`)
    const looked = listedAgentPath(ctx, entry, params.from, project)
    if (looked.at === 'missing') {
      throw new Error(`There is no ${originAgent(params.from)} Agent called “${params.id}” to copy.`)
    }
    if (looked.at === 'invalid') throw new Error(`“${params.id}” is not a real Agent folder, so it cannot be copied.`)
    const source = looked.path
    if (RANK[entry.origin] < RANK[params.to]) throw new Error(shadowedText(params.to, entry.origin, params.id))
    if (RANK[params.to] >= RANK[params.from]) {
      throw new Error(
        `A copy in ${params.to === 'user' ? 'your Agents' : 'the project'} would be shadowed by ${originCopy(params.from)} — copy it somewhere that comes first.`,
      )
    }
    const sourceRead = parseAgentDefinition(await readAgentSource(source), params.id)
    const sourceProblem = sourceRead.problems.find((one) => one.level === 'error')
    if (!sourceRead.agent || sourceProblem) {
      throw new Error(
        `${source} cannot be copied as an Agent${sourceProblem ? `: ${sourceProblem.at} — ${sourceProblem.text}` : '.'}`,
      )
    }
    // Phase 10's line-preserving editor can later rewrite only `prefer`. Until
    // then, refusing is safer than committing this machine's model names.
    if (params.to === 'project' && sourceRead.agent.prefer.some(exactSeat)) {
      throw new Error(
        `“${sourceRead.agent.name}” names models in its seats. A project's Agent names runtimes only, so it works on every machine. Keep it yours, or copy it once its seats name runtimes only.`,
      )
    }
    await verifyWorkspaceSelection(params.expectedFolder)
    const root = await rootOf(ctx, params.to, project)
    const destination = join(root, params.id)
    await verifyWorkspaceSelection(params.expectedFolder)
    await copyAgentFolder(dirname(source), destination, params.expectedFolder)
    ctx.push({ method: 'agent/changed', params: { project: params.to === 'project' ? (project ?? null) : null } })
    return found(await ctx.agents.read(params.id, project), {
      id: params.id,
      origin: params.to,
      path: join(destination, 'AGENT.md'),
    })
  },

  /** *Remove…*: moves a user or project Agent's folder to the Trash. Needs the desktop app; what ships cannot be removed. */
  'agent/remove': async (ctx, params) => {
    if (!ctx.options.trashPath) throw new Error('Moving an Agent to the Trash needs the desktop app.')
    const origin = params.origin as AgentOrigin
    if (origin === 'builtin') throw new Error('A built-in Agent cannot be removed; customize it first.')
    const project = await projectOf(ctx, params.project, params.expectedFolder)
    const entry = await ctx.agents.read(params.id, project)
    if (!entry) throw new Error(`There is no ${originAgent(origin)} Agent called “${params.id}” to remove.`)
    const looked = listedAgentPath(ctx, entry, origin, project)
    if (looked.at === 'missing') throw new Error(`There is no ${originAgent(origin)} Agent called “${params.id}” to remove.`)
    if (looked.at === 'invalid') throw new Error(`“${params.id}” is not a real Agent folder, so it cannot be removed.`)
    await verifyWorkspaceSelection(params.expectedFolder)
    await ctx.options.trashPath(dirname(looked.path))
    ctx.push({ method: 'agent/changed', params: { project: origin === 'project' ? (project ?? null) : null } })
    return null
  },

  /** Shows the file an Agent comes from in the OS file browser — the winner, or the copy at `origin`. Needs the desktop app. */
  'agent/reveal': async (ctx, params) => {
    if (!ctx.options.revealPath) throw new Error('Showing a file in the file browser needs the desktop app.')
    const project = await projectOf(ctx, params.project, params.expectedFolder)
    const entry = await ctx.agents.read(params.id, project)
    if (!entry) throw new Error(`There is no Agent called “${params.id}” here.`)
    const looked = listedAgentPath(ctx, entry, params.origin ?? entry.origin, project)
    if (looked.at === 'missing') throw new Error(`There is no Agent called “${params.id}” here.`)
    if (looked.at === 'invalid') throw new Error(`“${params.id}” is not a real Agent folder, so it cannot be revealed.`)
    await verifyWorkspaceSelection(params.expectedFolder)
    await ctx.options.revealPath(looked.path)
    return null
  },
} satisfies MethodsUnder<'agent/'>

export interface AgentSeatContext {
  board: string | null
  role: string | null
  environment?: Readonly<Record<string, string>>
  openingId?: SeatId
  grant?: SeatGrant
  /**
   * The limits this Seat is carried beyond its level: what it is held to on its runtime, read back before it is kept, and what it keeps
   * on its record and on its conversation (`SeatedAs.grant`) for as long as it lives, and again when it is seated anew.
   */
  limits?: CapabilityGrant
  /**
   * Set by the Goal plane from a Goal's persisted trigger origin, never by a
   * wire caller: the Seat is unattended, so this machine's unattended
   * unheld-ceiling policy — refuse unless a person chose otherwise — applies.
   */
  unattended?: boolean
  /** Set by the Goal plane from a run's own stored policy: what a seat that names no model starts on. */
  starts?: SeatStarts
  /**
   * Set by the Goal plane from a front-door run's own stored policy, never by
   * a wire caller: this Seat is kept only once its ceiling reads back held at
   * exactly the level it was seated at; any other candidate is closed before
   * its brief and passed over.
   */
  requireHeld?: true
  /**
   * Set by the Goal plane when the running Flow's role lets this seat ask
   * another agent (`ask:`), never by a wire caller: only then is the seat
   * offered `ask_agent`. The tool's own call-time check is the second lock.
   */
  offersAsk?: true
  /**
   * Set by the Goal plane when this Seat is seated holding a card, never by a
   * wire caller: the card's own words, handed over in the same first turn as
   * the brief. A Seat seated with a card and only its brief woke to a message
   * it called blank and had nothing to do (blind test, 2026-12-11).
   */
  card?: string
}

/**
 * Resolves, checks trust and ceiling, and builds the isolated input a
 * candidate's runtime session is created with — called before that session
 * exists, so `SessionOptions.attachments` can actually carry what this
 * function decides rather than describe a session already running unscoped.
 *
 * A refusal here (an unsuppressed unapproved default, most notably) is never
 * caught and retried against the next candidate: decision "refuse, never
 * substitute" means a runtime that cannot honor this Seat's declarations
 * fails the whole seating, in this candidate's own words, rather than
 * silently seating on a different runtime nobody announced.
 */
async function prepareAttachments(
  attachments: NonNullable<HostContext['attachments']>,
  subject: AttachmentSubject,
): Promise<PreparedAttachments> {
  return attachments.prepare(subject)
}

/**
 * Reads back what the runtime actually loaded and durably freezes it — or
 * writes nothing at all. An Agent with no `skills:`/`mcp:` declared resolves
 * to zero declarations, and this is never called for it: the plain path
 * stays plain, with no sidecar file and no input ever computed for it.
 *
 * The receipt comes from the runtime's own `attachmentReceipt`, read back
 * after the session exists — never assumed from what was requested. A
 * runtime with no such method, one that throws, or one that answers a key
 * that does not match what this Seat was actually prepared with, is treated
 * exactly like a runtime that loaded nothing: honest, never optimistic.
 */
async function finishAttachments(
  attachments: NonNullable<HostContext['attachments']>,
  runtime: AgentRuntime | undefined,
  sessionId: string,
  prepared: PreparedAttachments,
  record: SeatRecord,
): Promise<void> {
  if (prepared.declarations.length === 0) return
  // A readback that failed, or answered for another key, is "not loaded", never "loaded".
  await attachments.record(record, prepared, await receiptFrom(runtime, makeSessionId(sessionId), prepared.input.key))
}

/**
 * The runtime `seatAgent` would seat this Agent on by default — the same
 * candidate list, the same desk read and the same `chooseSeat` at the same
 * default ceiling — without opening anything. `attachment/review` asks this
 * so a person approves loading for the runtime (and build) the Seat will
 * actually check the approval against, never merely the first runtime that
 * happens to support attachments at all. `null` when no candidate would seat.
 */
export async function defaultSeatRuntime(ctx: HostContext, definition: AgentDefinition): Promise<string | null> {
  const list = candidatesFor(definition, await ctx.seating.read())
  if ('refused' in list) return null
  const desk = await readDesk(ctx, list.seats)
  const need: CeilingNeed = { level: ceilingWithin(definition.ceiling, grantOf(undefined)), unheld: unheldPolicy(ctx.state.state.preferences) }
  return chooseSeat(list.seats, nativeServerOffers(ctx, definition, desk.offers), need).seat?.runtime ?? null
}

/**
 * The limits a Seat is carried, in the one form the desk holds and keeps them in: every folder it names is the real folder on the
 * disk, as a person's are (`#realGrant`), so that a link is not what a later check compares against. A folder named by a relative
 * path is not looked up at all (the disk would read it against the host's own working folder, which nobody chose), and limits that
 * cannot be read as a grant are the narrowest there are, never none.
 */
const limitsOf = async (ctx: HostContext, carried: CapabilityGrant): Promise<CapabilityGrant> => {
  const checked = parseGrant(carried)
  if (checked === null) return UNREADABLE_GRANT
  if (checked.write === 'any') return checked
  const real = await Promise.all(checked.write.map((path) => ctx.workspaces.realPath(path)))
  return parseGrant({ ...checked, write: real }) ?? UNREADABLE_GRANT
}

/** What a Seat says of how it is held: how its level is, and what of its limits is only asked of its agent. */
const noteOf = (held: SeatHold, limits: CapabilityGrant | undefined, unheld: string | null, tried: boolean): string | null => {
  const base = held.how ?? held.why
  if (limits === undefined || tried && unheld === null) return base
  const asked = unheld === null ? 'Its limits are only asked of this agent.' : `Its limits are only asked of this agent: ${unheld}`
  return base === null ? asked : `${base}. ${asked}`
}

/** The one seating operation used by a plain Agent and by Goal staffing. */
/** The close of a Flow Seat's brief: its card is the run's next message, and until then there is nothing to do. */
const CARD_FOLLOWS = 'Your card comes in the next message from this Team\'s run. Until it arrives there is nothing to work on: reply with one line saying you are ready, and do nothing else.'

export async function seatAgent(
  ctx: HostContext,
  params: HostMethods['agent/seat']['params'],
  context: AgentSeatContext,
): Promise<{ session: HostMethods['agent/seat']['result']; record: SeatRecord }> {
  if (!isAbsolute(params.cwd)) throw new Error(`${params.cwd} is not an absolute path.`)
  const project = await projectOf(ctx, params.project, params.expectedFolder, 'start')
  const entry = await ctx.agents.read(params.id, project)
  const expected = params.expected
  if (expected && (!entry || entry.path !== expected.path || entry.origin !== expected.origin || entry.digest !== expected.digest)) {
    throw new Error('The selected Agent definition changed. Choose it again from the current folder.')
  }
  if (!entry) throw new Error(`No Agent called “${params.id}”.`)
  const { definition, digest } = entry
  if (!definition || digest === null) throw new Error(unusable(entry))

  const requested = context.grant?.kind === 'permission' ? context.grant.permission : params.permission
  const level = ceilingWithin(
    definition.ceiling,
    context.grant?.kind === 'ceiling' ? context.grant.level : grantOf(requested),
  )
  // The limits it is carried, as the desk keeps them (`limitsOf`): the ones it is held to, kept on its record, and seated with again.
  const limits = context.limits === undefined ? undefined : await limitsOf(ctx, context.limits)
  const preferences = ctx.state.state.preferences
  const strict = context.requireHeld === true
  const need: CeilingNeed = strict
    ? { level, unheld: 'refuse', required: true }
    : { level, unheld: context.unattended ? unattendedPolicy(preferences) : unheldPolicy(preferences) }
  // Its repository's identity on disk, not its path: computed once, the same
  // way `evidence/seen.ts` binds a command approval, so a repository deleted
  // and cloned again at the same path is a new incarnation and inherits
  // nothing. Only when this build is wired for attachments at all — an
  // unwired host has no trust store for the identity to matter to.
  const incarnation = ctx.attachments ? await incarnationOf(project ?? params.cwd) : ''
  const list = candidatesFor(definition, await ctx.seating.read(), params.seats)
  if ('refused' in list) throw new Error(`${definition.name} cannot be seated: ${list.refused}`)
  const candidates = list.seats
  await Promise.all([...new Set(candidates.map(candidate => candidate.runtime))].map(async id => {
    const runtime = ctx.runtimes.get(id)
    if (runtime && (runtime.health().state === 'idle' || runtime.health().state === 'starting')) {
      await ctx.runtimes.start?.(runtime).catch(() => {})
    } else if (runtime) {
      // A first launch can report unavailable before it has a process. The
      // host knows whether it is cold; an observed failure stays a refusal.
      await ctx.runtimes.prepareIntent?.(runtime).catch(() => {})
    }
  }))
  const desk = await readDesk(ctx, candidates, { unattended: context.unattended })
  const offers = nativeServerOffers(ctx, definition, desk.offers)
  const words = wordsFor(ctx, desk.catalogues, desk.registryNames)
  const said = (values: readonly PassedOver[]) => values.map((one) => candidateOf(one, words))
  const passed: PassedOver[] = []
  for (let rest = candidates; ; ) {
    const chosen = chooseSeat(rest, offers, need)
    passed.push(...chosen.passed)
    if (!chosen.seat) throw new SeatRefusedError(explainRefusal(passed), { candidates: said(passed) })
    const selected = chosen.seat
    rest = rest.slice(chosen.passed.length + 1)
    // Prepared before this candidate's session exists — never after — so a
    // capable runtime is actually handed the isolated filter at
    // `createSession`, instead of a native, unscoped session being asked
    // after the fact to account for attachments it was never given. A thrown
    // refusal here (an unsuppressed unapproved default) is deliberately not
    // caught: it fails the whole seating on this candidate's own runtime,
    // never falling through to try another one it never announced.
    const prepared: PreparedAttachments | undefined = ctx.attachments
      ? await prepareAttachments(ctx.attachments, {
          project: project ?? params.cwd,
          incarnation,
          agent: definition.id,
          origin: entry.origin,
          agentDigest: digest,
          runtime: selected.runtime,
          build: ctx.runtimes.get(selected.runtime)?.info.version ?? '',
          ceiling: level,
        })
      : undefined
    const attachmentsInput: SessionAttachments | undefined =
      prepared && prepared.declarations.length > 0 ? prepared.input : undefined
    const where = {
      cwd: await workspaceActionPath(params.cwd, params.expectedFolder, CONFINE_DEADLINE_MS), project, title: definition.name,
      ...(params.expectedFolder ? { expectedFolder: params.expectedFolder } : {}),
      ceiling: level,
      ...(definition.runtimeServers !== undefined ? { runtimeServers: definition.runtimeServers } : {}),
      ...(context.environment ? { environment: context.environment } : {}),
      ...(attachmentsInput ? { attachments: attachmentsInput } : {}),
      withheldTools: context.offersAsk ? [] : ['ask_agent'],
      // Its agent is told limits narrow it as it opens, before there is a record of them to say it: it answers none of its own requests.
      ...(isNarrowed(limits ?? null) ? { narrowed: true as const } : {}),
    }
    /* What nobody chose never keeps a seat from opening: what the window held for it is tried first, then its model
       alone, then the seat as its list has it. Only that last answer is the candidate's. */
    const start = startingSeat(selected, context.starts, offers, 'try')
    let spec = selected
    let opened: OpenedSeat | Unopened | null = null
    if (start !== selected) {
      for (const one of start.effort ? [start, { ...selected, model: start.model! }] : [start]) {
        const answer = await openAsAsked(ctx, one, where, words)
        if (!('reason' in answer)) {
          spec = one
          opened = answer
        } else if (answer.about === 'else') {
          // Nothing held for it was at fault, so it would fail the same way again: this is the candidate's answer.
          opened = { ...passedFor(selected, answer.reason), ...(answer.left ? { left: answer.left } : {}) }
        } else if (answer.about !== 'model') continue
        break
      }
    }
    opened ??= await openAsAsked(ctx, selected, where, words)
    if ('reason' in opened) {
      passed.push(opened)
      // The runtime refused the effort itself: stop here, on this candidate's
      // own line, rather than seating a different runtime in silence (#1013).
      if (opened.fatal) {
        const untried = rest.length > 0
          ? ` ${rest.length === 1 ? 'One more candidate was' : `${rest.length} more candidates were`} not tried: the effort asked for is this seat's to fix, not a reason to try another agent.`
          : ''
        throw new SeatRefusedError(explainRefusal(passed) + untried, { candidates: said(passed) })
      }
      continue
    }

    const held = await ctx.seats.hold(opened.runtime, opened.sessionId, level)
    /* The limits it is carried beyond its level are held on it now, and read back, so that what only its agent is asked to keep is
       known before it is kept, on every path a Seat is seated by. A level that is not held is not asked more of: that Seat is refused
       for its level, or is one whose controls are only asked, and its limits with them. */
    const tried = limits !== undefined && held.ceiling.hold === 'held' && held.ceiling.level === level
    let unheld: string | null = null
    if (limits !== undefined && tried) {
      try {
        unheld = await ctx.seats.holdLimits(opened.runtime, opened.sessionId, limits)
      } catch (error) {
        unheld = `Its limits could not be held: ${messageOf(error)}`
      }
    }
    if (!strict && (held.ceiling.hold !== 'held' || unheld !== null) && need.unheld === 'refuse') {
      const left = await ctx.seats.discard(opened.runtime, opened.sessionId)
      passed.push({ ...passedFor(selected, { kind: 'unheld', level, detail: held.ceiling.hold !== 'held' ? held.why : unheld }), left })
      continue
    }
    const seated: SeatedAs = {
      agent: definition.id,
      name: definition.name,
      briefDigest: digest,
      ...(definition.runtimeServers !== undefined ? { runtimeServers: definition.runtimeServers } : {}),
      standing: standingOf(definition.ceilingFrom, level),
      seatLabel: opened.label,
      passedOver: said(passed),
      ceiling: held.ceiling,
      ceilingNote: noteOf(held, limits, unheld, tried),
      ...(limits !== undefined ? { grant: limits } : {}),
    }
    let record!: SeatRecord
    const keep = async (): Promise<void> => {
      if (context.openingId !== undefined) {
        throw new Error('A fixed Goal opening must be staged by the Goal assignment journal.')
      }
      record = await ctx.evidence.seats.opened({
        agent: { id: definition.id, name: definition.name, origin: entry.origin },
        briefDigest: digest,
        ...(definition.runtimeServers !== undefined ? { runtimeServers: definition.runtimeServers } : {}),
        seat: spec,
        seatLabel: seated.seatLabel,
        passedOver: seated.passedOver,
        standing: seated.standing,
        ceiling: seated.ceiling,
        ...(opened.checkout ?? { cwd: params.cwd, ...(project ? { project } : {}) }),
        session: { runtime: opened.runtime, sessionId: opened.sessionId },
        board: context.board,
        role: context.role,
        ...(limits !== undefined ? { grant: limits } : {}),
      })
    }
    const unrecorded = (error: unknown): Error => new Error(
      `${definition.name} was seated on ${describeSeat(selected, words)}, and its Seat record could not be written, so the conversation was closed: ${messageOf(error)}`,
    )
    if (strict) {
      /* Held-only admission: the candidate is provisional until its readback
         says held at exactly this level, and its Seat is durable; anything
         else closes it before a brief, a tool or a card reaches it, and the
         next candidate is tried — never the same one at a weaker ceiling. */
      let left: SeatLeft | null = null
      let unkept: unknown = null
      try {
        await keepHeldSeat({
          open: async () => opened,
          ceiling: () => held.ceiling,
          /* What was read back of its limits is asked about once more, just before it is kept: an agent that answered a call late, or a
             second set of limits on the same handle, may have changed what was read, and a Seat is never kept on that. */
          unheld: () => unheld ?? (tried ? ctx.seats.limitsUnsettled(opened.runtime, opened.sessionId) : null),
          keep: async () => {
            try { await keep() } catch (error) { unkept = error; throw error }
          },
          close: async (seat) => {
            if (unkept !== null) await ctx.seats.retire(seat.runtime, seat.sessionId)
            else left = await ctx.seats.discard(seat.runtime, seat.sessionId)
          },
        }, level)
      } catch (error) {
        if (error instanceof HeldRefusal) {
          const detail = error.why ?? (held.ceiling.hold === 'held' && held.ceiling.level !== level
            ? `it reads back holding ${held.ceiling.level}, not ${level}`
            : held.why)
          passed.push({ ...passedFor(selected, { kind: 'unheld', level, detail, required: true }), left })
          continue
        }
        if (error instanceof AggregateError) {
          throw Object.assign(new Error(`${definition.name} was refused on ${describeSeat(selected, words)}, and closing that conversation failed. Stop it from the Goal before retrying.`), {
            session: { runtime: opened.runtime, sessionId: opened.sessionId },
          })
        }
        throw unrecorded(error)
      }
    } else {
      try {
        await keep()
      } catch (error) {
        await ctx.seats.retire(opened.runtime, opened.sessionId)
        throw unrecorded(error)
      }
    }
    if (ctx.attachments && prepared) {
      try {
        await finishAttachments(ctx.attachments, ctx.runtimes.get(opened.runtime), opened.sessionId, prepared, record)
        // Beside the session, the same way `seatedAs` is: the tool gateway
        // resolves a live caller token to this Seat through the registry,
        // never by re-deriving it, so a re-announced session cannot forget it.
        ctx.registry.recordAttachmentSeat(runtimeId(opened.runtime), makeSessionId(opened.sessionId), record.id)
      } catch (error) {
        await ctx.evidence.seats.closeId?.(record.id, 'deleted').catch(() => {})
        await ctx.seats.retire(opened.runtime, opened.sessionId)
        throw new Error(
          `${definition.name} was seated on ${describeSeat(selected, words)}, and its attachment record could not be written, so the conversation was closed: ${messageOf(error)}`,
        )
      }
    }
    try {
      await verifyWorkspaceSelection(params.expectedFolder, CONFINE_DEADLINE_MS)
      const brief = agentOrder(definition.brief, level, params.cwd)
      // A Flow's own Seat is handed its card by the run, in a message of its own after this one. Without saying so the
      // brief arrived as a task-less turn, and the Seat spent it asking what the task was (blind test, 2026-12-12).
      const first = context.card ? `${brief}\n\n${context.card}` : context.role !== null && context.board !== null ? `${brief}\n\n${CARD_FOLLOWS}` : brief
      await ctx.seats.order(opened.runtime, opened.sessionId, first)
    } catch (error) {
      await ctx.evidence.seats.closeId?.(record.id, 'deleted').catch(() => {})
      await ctx.seats.retire(opened.runtime, opened.sessionId)
      throw new BriefNotHandedOverError(
        `${definition.name} was seated on ${describeSeat(selected, words)}, and its brief could not be handed over, so the conversation was closed: ${messageOf(error)}`,
      )
    }
    return { session: ctx.seats.recordAgent(opened.runtime, opened.sessionId, seated), record }
  }
}

/**
 * The project a request named, held to the folders opened here.
 *
 * A project's Agents are read from beneath it, and `project` crossed a socket
 * the host trusts nothing from: unconfined, a request could have the host list
 * `.harnessdesk/agents` under any directory on the disk and read what is in it.
 * So it answers to the rule the git verbs answer to, `confineGitRoot`: an open
 * folder, or the top of the repository an open folder sits in. The second half
 * is not a courtesy — a project keeps its Agents at the top of its repository,
 * and a person who opened a subfolder of it still means that repository. Both
 * sides are compared as real paths, so a link inside an open folder does not
 * lead out of it, and what is read is the path the host answered, not the text
 * that arrived.
 *
 * A relative path is refused here rather than handed on: the host would resolve
 * it against wherever it happened to be started.
 *
 * File verbs match `id` against the roster and then `listedAgentPath` checks
 * that the matched entry is one folder name at the exact tier path before any
 * path is acted on. The unread-project placeholder is deliberately not one.
 *
 * A folder inside a checkout is read as that checkout's top (`topLevel`),
 * because that is where a project keeps its Agents.
 */
export const projectOf = async (
  ctx: HostContext, project: string | undefined, expectedFolder?: WorkspaceFolderBinding, intent?: 'start',
): Promise<string | undefined> => {
  const deadline = intent === 'start' ? CONFINE_DEADLINE_MS : undefined
  const startFolder = intent === 'start' ? expectedFolder?.path ?? project : undefined
  if (expectedFolder) await verifyAgentProject(project, expectedFolder, ctx.workspaces.topLevel, deadline)
  if (project === undefined) return undefined
  if (!isAbsolute(project)) throw new Error(`${project} is not an absolute path.`)
  const confined = await ctx.workspaces.confineGitRoot(project, startFolder)
  /* A project keeps its Agents at the top of its checkout, and a person often
     opens a folder inside it — so a folder is read as the checkout it is in: a
     subfolder as its repository's top, a linked worktree as its own. The top
     is held to the same rule the folder was, so this never reaches a
     repository nobody opened part of. */
  const top = await ctx.workspaces.topLevel(confined)
  const root = top === null || top === confined ? confined : await ctx.workspaces.confineGitRoot(top, startFolder)
  await verifyWorkspaceSelection(expectedFolder, deadline)
  return root
}

/** Why an entry cannot be seated: its first error, where it is, in the file's own terms. */
export const unusable = (entry: AgentEntry): string => {
  const problem = entry.problems.find((one) => one.level === 'error')
  return `${entry.path} cannot be used: ${problem ? `${problem.at} — ${problem.text}` : 'it could not be read'}`
}

/** A list of seats to try, and where it came from — `candidatesFor`'s answer when it has one. */
interface CandidateList {
  readonly from: 'seats' | 'machine' | 'prefer'
  readonly seats: readonly FlowSeat[]
}

/**
 * The seats one Agent tries here, highest precedence first: a seating's own
 * `seats`, then this machine's entry for it, then its `prefer` — each replacing
 * the next, never merged with it.
 *
 * An entry this machine has for it that cannot be read is a refusal, never a
 * fall back to `prefer`: the person replaced that list here, and seating on it
 * anyway is the quiet kind of substitution. So is a file that cannot be read
 * at all, because nobody can say whether it held an entry for this Agent —
 * which is also why that whole-file refusal never claims to be "for it": the
 * file may never have named this Agent at all. And it calls the file unusable
 * rather than unreadable: a whole-file problem already says in a sentence what
 * went wrong ("it could not be read: …", "it is not JSON: …"), and "cannot be
 * read: it could not be read" would say it twice.
 */
const candidatesFor = (
  definition: AgentDefinition,
  machine: MachineSeating,
  seats?: readonly FlowSeat[],
): CandidateList | { readonly refused: string } => {
  if (seats?.length) return { from: 'seats', seats }
  const broken = machine.problems.find((one) => one.id === definition.id || one.id === null)
  if (broken) {
    const where =
      broken.id === null
        ? `this machine's seats in ${machine.path} cannot be used`
        : `this machine's seats for it in ${machine.path} cannot be read${broken.at ? ` at ${broken.at}` : ''}`
    return { refused: `${where}: ${broken.text} — edit this machine's seats to fix it.` }
  }
  const entry = machine.entries.find((one) => one.id === definition.id)
  return entry ? { from: 'machine', seats: entry.seats } : { from: 'prefer', seats: definition.prefer }
}

/** Which tier outranks which: a copy is only worth making where it comes first. */
const RANK: Readonly<Record<AgentOrigin, number>> = { project: 0, user: 1, builtin: 2 }

const exactSeat = (seat: FlowSeat): boolean => Boolean(seat.model || seat.effort || seat.thinking)

export const originAgent = (origin: AgentOrigin): string =>
  origin === 'builtin' ? 'built-in' : origin === 'user' ? 'personal' : 'project'

const originCopy = (origin: AgentOrigin): string =>
  origin === 'builtin' ? 'the built-in copy' : origin === 'user' ? 'your copy' : "the project's copy"

const shadowedText = (to: 'user' | 'project', winner: AgentOrigin, id: string): string => {
  const by = winner === 'project' ? `the project “${id}”` : winner === 'user' ? `your “${id}”` : `the built-in “${id}”`
  return `A copy in ${to === 'user' ? 'your Agents' : 'the project'} would be shadowed by ${by} already there — remove or rename it first.`
}

/** The file of the copy of an Agent found at one tier — the winner, or one it shadows — or null. */
const copyAt = (entry: AgentEntry, origin: AgentOrigin): string | null =>
  entry.origin === origin ? entry.path : (entry.shadows.find((one) => one.origin === origin)?.path ?? null)

export type ListedAgentPath =
  | { readonly at: 'found'; readonly path: string }
  | { readonly at: 'missing' }
  | { readonly at: 'invalid' }

/**
 * The one path a file verb may act on. A roster error placeholder has a slash
 * in its id and names the directory itself; a malformed entry may name any
 * other path. Neither becomes a copy, Trash target or reveal merely because it
 * appeared in the roster.
 */
export const listedAgentPath = (
  ctx: HostContext,
  entry: AgentEntry,
  origin: AgentOrigin,
  project: string | undefined,
): ListedAgentPath => {
  const path = copyAt(entry, origin)
  if (!path) return { at: 'missing' }
  if (!entry.id || entry.id === '.' || entry.id === '..' || basename(entry.id) !== entry.id) return { at: 'invalid' }
  const root =
    origin === 'user'
      ? ctx.agents.roots.user
      : origin === 'builtin'
        ? ctx.agents.roots.builtin
        : project
          ? join(project, PROJECT_AGENT_DIR)
          : null
  if (!root || path !== join(root, entry.id, 'AGENT.md')) return { at: 'invalid' }
  return { at: 'found', path }
}

/** Why a one-line update was refused when its file moved on since it was shown. */
export const staleUpdate = (path: string): string =>
  `${path} has changed since the update was shown to you. Open Update… again to see what it would change now.`

export const updatable = async (
  ctx: HostContext,
  params: { readonly id: string; readonly origin: 'user' | 'project'; readonly project?: string; readonly expectedFolder?: WorkspaceFolderBinding },
): Promise<{ readonly path: string; readonly folder: string; readonly project: string | undefined }> => {
  const project = await projectOf(ctx, params.project, params.expectedFolder)
  const entry = await ctx.agents.read(params.id, project)
  const looked = entry ? listedAgentPath(ctx, entry, params.origin, project) : ({ at: 'missing' } as const)
  if (looked.at === 'missing') throw new Error(`There is no ${originAgent(params.origin)} Agent called “${params.id}” to update.`)
  if (looked.at === 'invalid') throw new Error(`“${params.id}” is not a real Agent folder, so it cannot be updated.`)
  const folder =
    params.origin === 'project'
      ? await projectAgentFolder(project ?? '', params.id)
      : await userAgentFolder(ctx.agents.roots.user, params.id)
  return { path: looked.path, folder, project }
}

/** Where a new or copied Agent goes: this machine's roster, or the project's own, made inside it. */
const rootOf = async (ctx: HostContext, to: 'user' | 'project', project: string | undefined): Promise<string> => {
  if (to === 'user') return ctx.agents.roots.user
  if (!project) throw new Error('Name the project to write the Agent into.')
  return projectAgentDir(project)
}

/** The exact entry just written, which the roster must now list and parse. */
export const found = (
  entry: AgentEntry | null,
  expected: { readonly id: string; readonly origin: AgentOrigin; readonly path: string },
): AgentEntry => {
  if (!entry || !entry.definition || entry.origin !== expected.origin || entry.path !== expected.path) {
    throw new Error(
      `“${expected.id}” was written and did not read back as the ${originAgent(expected.origin)} Agent at ${expected.path}.`,
    )
  }
  return entry
}

/** Which field Save owns did not survive its own writer and parser byte for meaning. */
const savedFieldMismatch = (
  definition: AgentDefinition,
  name: string,
  description: string | null,
  ceiling: AgentDefinition['ceiling'],
  prefer: readonly FlowSeat[],
): 'name' | 'description' | 'ceiling' | 'preferred seats' | null => {
  if (definition.name !== name) return 'name'
  if ((definition.description ?? null) !== description) return 'description'
  if (definition.ceiling !== ceiling) return 'ceiling'
  if (definition.prefer.length !== prefer.length) return 'preferred seats'
  if (!definition.prefer.every((seat, index) => sameSeat(seat, prefer[index]!))) return 'preferred seats'
  return null
}

/**
 * One Agent, weighed for `agent/seat/dry`: already blocked, or a candidate
 * list still waiting on the desk's own reads, with its own `prefer` beside it
 * — read once here, whether or not it ends up weighed as `own`. Given its own
 * name rather than inferred, so the union stays the one written here —
 * combining these two shapes through plain, unannotated return statements
 * pads each with the other's keys as optional `undefined`, which defeats the
 * `'plan' in one` / `'list' in one` checks below that tell them apart.
 */
type Weighed =
  | { readonly plan: SeatPlan }
  | {
      readonly entry: AgentEntry
      readonly list: CandidateList | { readonly refused: string }
      readonly definition: AgentDefinition
      readonly need: CeilingNeed
    }

/**
 * A registry snapshot's name for an id, worth showing: never blank or
 * whitespace, and null both when the id is not there and when the name it
 * gave it is nothing a label should start with.
 */
const registryNameIn = (names: ReadonlyMap<string, string>, id: string): string | null =>
  names.get(id)?.trim() || null

/**
 * The words a seat is said in here. A runtime added to the desk by the name
 * it presents; one that is not, by the name the desk knows it by
 * (`knownAgent`), or, failing that, the name `registryNames` gives it —
 * `readDesk`'s own snapshot of the public registry (`desk.registryNames`),
 * the same one `couldAdd` already judged the id against, so a name is never
 * read from a fresher document than the fix was; and one neither names, by
 * its id, which is the last word left. A model and an effort by the labels
 * its runtime answered with, where it answered.
 */
const wordsFor = (
  ctx: HostContext,
  catalogues: ReadonlyMap<string, readonly ModelInfo[]>,
  registryNames: ReadonlyMap<string, string> = new Map(),
): SeatWords => {
  const model = (runtime: string, id: string | null | undefined) =>
    id ? catalogues.get(runtime)?.find((one) => one.id === id) : undefined
  return {
    runtime: (id) => {
      const runtime = ctx.runtimes.get(id)
      if (runtime) return ctx.runtimes.infoOf(runtime).presentation.name
      return knownAgent(id)?.name ?? registryNameIn(registryNames, id) ?? id
    },
    model: (runtime, id) => model(runtime, id)?.displayName ?? id,
    effort: (runtime, id, effort) =>
      model(runtime, id)?.reasoningLevels.find((level) => level.id === effort)?.label ?? effortWord(effort),
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Whether a seat's own failure to open is the runtime itself refusing the
 * effort asked for — never a guess from some other failure family, and never
 * true for a seat that asked for no effort at all.
 *
 * Told apart by the typed `OptionRefusedError` both adapters throw for a pick
 * their own local check refuses (`@harnessdesk/protocol`'s `refuseOptionValue`,
 * applied in `AcpSession.setOption` and Codex's `CodexSession.setOption`),
 * never by matching an adapter's own wording: an ACP agent may answer
 * `session/set_config_option` with anything it likes, and that refusal is a
 * plain `Error`, not this one, and rightly not read as meaning the same thing.
 *
 * This is the case a dry run could not always catch (`unavailableSeats` in
 * `methods/flows.ts`, when a runtime was not running or its catalogue named
 * no levels) — so it is caught here instead, at the one place it is finally
 * knowable, and held to the same rule: never seat a different runtime in
 * silence over it (#1013).
 */
const refusedEffort = (seat: FlowSeat, error: unknown): boolean =>
  Boolean(seat.effort) && error instanceof OptionRefusedError && error.optionId === 'effort'

/**
 * The sentence for a seat this desk will not try to fix by trying another
 * runtime: the runtime's own label for the level asked, never the wire id,
 * with the full stop a caller that appends more prose after it (`seatAgent`'s
 * "N more candidates were not tried…") depends on to read as two sentences,
 * not a run-on one.
 */
const noEffortWhy = (words: SeatWords, seat: FlowSeat): string =>
  `${words.runtime(seat.runtime)} does not offer ${words.effort(seat.runtime, seat.model, seat.effort!)} effort.`

/** A candidate that did not open, with what the failure was about where the desk can tell; absent, it cannot. */
type Unopened = PassedOver & { readonly about?: 'model' | 'effort' | 'else' }

/**
 * What a refused opening was about, from the failure itself: the model or the effort asked for, or neither: a sign-in
 * the agent wants, a conversation it answered with that the desk already holds, another control it refused, or an agent
 * that is no longer there to ask.
 */
const failedOn = (ctx: HostContext, runtime: string, error: unknown): Unopened['about'] => {
  if (isSignInRefusal(error) || leftOnFailure(error)?.kind === 'alreadyHeld') return 'else'
  if (error instanceof OptionRefusedError) return error.optionId === 'model' || error.optionId === 'effort' ? error.optionId : 'else'
  return ctx.runtimes.get(runtimeId(runtime))?.health().state === 'unavailable' ? 'else' : undefined
}

/**
 * Opens one candidate and holds it to what it asked for: the open seat, or the
 * candidate passed over with why — and then nothing the seating opened is left
 * open, unless somebody took it up meanwhile.
 *
 * A seat that fails part-way through opening is discarded by the host before
 * the failure reaches here, and what that left is noted on the failure
 * (`leftOnFailure`) — as is a runtime answering with a conversation the desk
 * already holds, which is refused before anything is done to it; one that
 * opens on something else is discarded here (`ctx.seats.discard`), and the
 * discard is waited for, so the next candidate is only opened once this one is
 * gone. Either way, what the conversation was left as goes on the candidate's
 * line — left as it is, because somebody used it or it was never the
 * seating's, or archived, because it could not be deleted — never dropped.
 *
 * A failure the runtime blamed on the effort itself (`refusedEffort`) is
 * recorded as `noEffort`, not `couldNotOpen` — the fix is the seat's own
 * effort, never the runtime — worded in the runtime's own label for the level
 * asked, never the wire option id, and marked `fatal`: the caller's loop
 * stops on this candidate rather than trying the next one. So is an effort
 * that was not refused outright but simply dropped at open — a greyed control
 * a family with one level declares, the way `session/new` drops a pick that
 * has no place — and only found once the read-back differs from what was
 * asked: when effort is the *only* difference, it is exactly as much the
 * seat's own instruction to fix as a runtime that says no outright.
 *
 * The two are worded differently, though, because they are different facts: a
 * refusal at open means the runtime named nothing to run instead, so "does
 * not offer" is true. A read-back difference means it opened and is running
 * *something* — its own spelling of the level asked, or a concrete level
 * answering a `default` ask, which the pre-open check deliberately lets
 * through — so the sentence stays the difference one (`openedOtherwise`),
 * only marked `fatal` the same way (#1023).
 */
const openAsAsked = async (
  ctx: HostContext,
  seat: FlowSeat,
  where: {
    readonly cwd: string
    readonly project?: string
    readonly expectedFolder?: WorkspaceFolderBinding
    readonly title: string
    readonly environment?: Readonly<Record<string, string>>
    readonly ceiling?: CeilingLevel
    readonly runtimeServers?: readonly string[]
    readonly attachments?: SessionAttachments
    readonly withheldTools?: readonly string[]
    readonly narrowed?: true
  },
  words: SeatWords,
): Promise<OpenedSeat | Unopened> => {
  let opened: OpenedSeat
  try {
    opened = await ctx.seats.open(seat, where)
  } catch (error) {
    if (refusedEffort(seat, error)) {
      return { seat, why: noEffortWhy(words, seat), reason: { kind: 'noEffort', effort: seat.effort! }, fatal: true as const, about: 'effort' as const }
    }
    const left = leftOnFailure(error)
    const about = failedOn(ctx, seat.runtime, error)
    return { ...passedFor(seat, { kind: 'couldNotOpen', detail: messageOf(error) }), ...(left ? { left } : {}), ...(about ? { about } : {}) }
  }
  const found = differencesOf(seat, opened.running)
  if (found.length === 0) return opened
  const left = await ctx.seats.discard(opened.runtime, opened.sessionId)
  // A pick this model had no place for is dropped quietly at open — the way a
  // greyed control is — rather than refused; read back, it looks exactly like
  // any other openedOtherwise difference. When effort is the *only* one, it
  // is held to the same rule as a runtime that refuses it outright
  // (`refusedEffort` above): an asked-for effort is the seat's own
  // instruction to fix, never a reason to quietly try a different runtime —
  // so this stops the seating (`fatal`) exactly as that branch does.
  //
  // The sentence still has to be the true one, though: read back, `running`
  // may be a level the runtime actually took, in its own spelling, or a
  // concrete level answering a `default` ask — never "nothing", the case
  // `noEffortWhy` (and a real `refusedEffort`) means. Saying "does not offer"
  // here would be false whenever the runtime named what it ran instead, so
  // this keeps the difference sentence (`openedOtherwise`) and only marks it
  // fatal (#1023).
  if (found.length === 1 && found[0]!.field === 'effort' && seat.effort) {
    const reason = { kind: 'openedOtherwise' as const, differences: found }
    // A full stop of our own, exactly as `noEffortWhy` carries one: a caller
    // that stops the seating here appends more prose after `why` (`seatAgent`'s
    // "N more candidates were not tried…"), which needs two sentences, not a
    // run-on one, and `sentenceOf`'s own `openedOtherwise` phrase carries none.
    return { seat, why: `${sentenceOf(seat.runtime, reason)}.`, reason, fatal: true as const, left, about: 'effort' as const }
  }
  // What runs differently goes with the model, a thinking switch included: the seat is worth opening again without it.
  const about = found.some(one => one.field === 'effort') && !found.some(one => one.field === 'model') ? 'effort' as const : 'model' as const
  return { ...passedFor(seat, { kind: 'openedOtherwise', differences: found }), left, about }
}

/**
 * What this desk can seat on each runtime named, and the models each
 * answered with — one read, for every Agent a dry run or a seating asks
 * about at once.
 */
interface Desk {
  readonly offers: readonly SeatOffer[]
  /** Each runtime's models as it named them, where the list was read — for the words, not the choice. */
  readonly catalogues: ReadonlyMap<string, readonly ModelInfo[]>
  /**
   * The public registry's ids and names, from the one cache read this call
   * made to judge an id neither added nor known — empty when nothing here
   * ever needed one. Carried so `wordsFor` names a candidate from the same
   * document `couldAdd` judged it against, never a second, possibly fresher,
   * read of the same cache.
   */
  readonly registryNames: ReadonlyMap<string, string>
}

interface SeatReadOptions {
  readonly background?: boolean
  readonly unattended?: boolean
}

/**
 * What this desk can seat on each runtime the candidates name, read from the
 * desk itself — never assumed, and never a failed read passed off as an answer.
 *
 * - **Installed** is the runtime registry. A runtime this desk has added, with
 *   its program on this machine, is read below for what it offers; one added
 *   whose program is not on this machine gets an offer that says so
 *   (`notInstalled`), and nothing more of it is read. An id this desk has not
 *   added gets no offer at all when it could be added (`couldAdd`), and an
 *   offer that says so when it could not (`unknownRuntime`) — never read as
 *   though adding it would help.
 * - **Unavailable** is its own health when that is not ready — too old,
 *   crashed, still starting — in its own words; or, when asking for its
 *   account failed outright, that failure, in the words it came back with.
 * - **Silent** is its account not answering within the deadline: nothing else
 *   about the runtime is read, and it is not waited for past it.
 * - **Signed in** is the accounts plane: an account on it, or an agent that keeps
 *   its own credential where the desk cannot see it and so never asks for one.
 * - **Spent** is the runtime's binding window after known model stops are
 *   set aside. An unplaced spent scope always holds unattended seating.
 * - **Models** is the runtime's own list, or null when it could not be read —
 *   never empty for unread, which the chooser would take for "offers none",
 *   and which is exactly what a picker's list says about an agent that never
 *   managed to declare one (`catalogueOf`).
 * - **Efforts** are null: a runtime declares them per session, so they are held
 *   to account once the seat is open, not guessed at here.
 */
export const readDesk = async (ctx: HostContext, candidates: readonly FlowSeat[], options: SeatReadOptions = {}): Promise<Desk> => {
  const ids = [...new Set(candidates.map((one) => one.runtime))]
  const runtimes: AgentRuntime[] = []
  /*
   * The registry snapshot `couldAdd` and, later, `wordsFor` both judge an id
   * against — read at most once per call, lazily, the first time this loop
   * meets an id that is neither added nor `knownAgent`. Two separate reads of
   * the cache, one here and another when the plan is named, could straddle a
   * refetch between them and give one candidate a fix from one document and a
   * name from another; this call reads it once and both questions are put to
   * that one answer.
   */
  let registryNames: ReadonlyMap<string, string> | null = null
  const registrySnapshot = (): ReadonlyMap<string, string> => {
    registryNames ??= ctx.options.agents?.registryNames() ?? new Map()
    return registryNames
  }
  // An id this desk has not added but could, and one it could not add at
  // all, are not the same refusal — the first is fixed by adding it, the
  // second only by fixing the seats that name it — so which of the two an id
  // is gets decided here, once, rather than at every candidate naming it.
  const unknown: SeatOffer[] = []
  for (const id of ids) {
    const runtime = ctx.runtimes.get(id)
    if (runtime) {
      runtimes.push(runtime)
    } else if (!couldAdd(id, registrySnapshot)) {
      unknown.push({ runtime: id, unknownRuntime: true, models: null, efforts: null, signedIn: false, spent: false })
    }
  }
  if (runtimes.length === 0) return { offers: unknown, catalogues: new Map(), registryNames: registryNames ?? new Map() }
  const deadline = seatReadDeadline(ctx)
  // Started, not yet awaited: usage is read for every runtime at once, and
  // waiting for it here before a single account or model read even begins is
  // exactly the wait this deadline exists to bound. `offerOf` awaits it only
  // once it actually needs `reports`, near the end of its own reads, so the
  // two run concurrently.
  const reports = usageWithin(ctx, runtimes, deadline)
  const reads = runtimes.map((runtime) => offerOf(ctx, runtime, reports, deadline, options))
  // Every read settles before anything is answered, a failure included.
  // `Promise.all` gives up at the first read that throws, and this call would
  // then return with the usage read, and every other runtime's reads, still
  // running behind it — each on a timer of its own.
  for (const read of await Promise.allSettled([reports, ...reads])) {
    if (read.status === 'rejected') throw read.reason
  }
  const settled = await Promise.all(reads)
  return {
    offers: [...settled.map((one) => one.offer), ...unknown],
    catalogues: new Map(settled.flatMap((one) => (one.catalogue ? [[one.offer.runtime, one.catalogue] as const] : []))),
    registryNames: registryNames ?? new Map(),
  }
}

/**
 * Whether an id this desk has not added is one it could add: an agent the
 * desk knows how to run (`knownAgent`), or one `registryNames` — the given
 * snapshot of the public registry, as it was last fetched — lists. What
 * Settings › Runtimes offers to add. `registryNames` is read only when
 * `knownAgent` does not already answer, so a candidate this desk knows of its
 * own accord never touches the registry cache at all; the snapshot itself is
 * `readDesk`'s own, read from the cache and never fetched for this (see
 * `readDesk`): every read a seating makes before it chooses is held to the
 * seating's deadline, and a fetch would not be. With nothing cached, the
 * desk's own list decides alone.
 */
const couldAdd = (id: string, registryNames: () => ReadonlyMap<string, string>): boolean =>
  knownAgent(id) !== undefined || registryNames().has(id)

/** `seatReadDeadlineMs`, held to a deadline a real timer can use: finite and positive, or the default. */
const seatReadDeadline = (ctx: HostContext): number => {
  const ms = ctx.options.seatReadDeadlineMs
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : SEAT_READ_DEADLINE_MS
}

/**
 * The usage each runtime reports, within the deadline — or, past it, the last
 * reading the desk already holds for it.
 *
 * Usage is read for every runtime at once, so one silent source would hold
 * every seating. A window the desk cannot read now is one the runtime states
 * again on the first turn, and the last reading is still a reading; a runtime
 * with none is not known to be spent, exactly as before a reading exists.
 *
 * The fallback is metered runtimes only (`ctx.runtimes.metered`), the same
 * runtimes the normal path would have reported on: one switched off is never
 * read for usage at all, so an old cached reading for it — if that runtime
 * had one before it was switched off — must not be read back in here as
 * today's answer.
 */
const usageWithin = async (
  ctx: HostContext,
  runtimes: readonly AgentRuntime[],
  deadline: number,
): Promise<readonly UsageReport[]> => {
  const read = await within(() => ctx.usage().reports(), deadline)
  if (read.settled === 'value') return read.value
  if (read.settled === 'late') {
    ctx.logger.warn('a seating read no usage within its deadline, so the last readings stand in', { afterMs: deadline })
  } else {
    ctx.logger.warn('a seating could not read usage, so the last readings stand in', { error: String(read.error) })
  }
  const metered = new Set(ctx.runtimes.metered().map((runtime) => String(runtime.info.id)))
  return runtimes.flatMap((runtime) => {
    if (!metered.has(String(runtime.info.id))) return []
    const last = ctx.usage().cached(runtime.info.id)
    return last ? [last] : []
  })
}

export const offerOf = async (
  ctx: HostContext,
  runtime: AgentRuntime,
  reports: Promise<readonly UsageReport[]>,
  deadline: number,
  options: SeatReadOptions = {},
): Promise<{ readonly offer: SeatOffer; readonly catalogue: readonly ModelInfo[] | null }> => {
  const id = String(runtime.info.id)
  // Nothing else is read about a runtime that cannot open a conversation; the chooser stops at why.
  const unread = { models: null, efforts: null, signedIn: false, spent: false }
  const only = (offer: SeatOffer) => ({ offer, catalogue: null })
  let health: RuntimeHealth
  try {
    health = runtime.health()
  } catch (error) {
    // A runtime that cannot even say whether it is ready is passed over with
    // that said — the same as one that answered "unavailable" itself — and
    // not a reason for every other candidate's own read to go unanswered:
    // one runtime's read failing must not blank the whole desk's plan.
    return only({ runtime: id, unavailable: messageOf(error), ...unread })
  }
  /* Added, and its program is missing. Offered with that said rather than
     dropped: a runtime nobody added is fixed by adding it, and this one by
     installing what it runs, and only an offer can carry the difference. */
  if (health.state === 'unavailable' && health.reason === 'notInstalled') {
    return only({ runtime: id, notInstalled: true, ...unread })
  }
  if (health.state === 'unavailable') {
    const why = health.remediation ? `${health.message} ${health.remediation}` : health.message
    return only({ runtime: id, unavailable: why, ...unread })
  }
  if (health.state === 'starting') return only({ runtime: id, unavailable: 'it is still starting', ...unread })

  let signedIn = true
  // An agent that keeps its own credential is never asked to sign in here.
  if (ctx.runtimes.infoOf(runtime).capabilities.account !== false) {
    const account = await within(() => readRuntimeAccount(runtime, options.background ?? false), deadline)
    if (account.settled === 'late') return only({ runtime: id, silent: deadline, ...unread })
    if (account.settled === 'error') {
      return only({ runtime: id, unavailable: `its account could not be read — ${messageOf(account.error)}`, ...unread })
    }
    // Nobody has asked an unchecked agent yet (#1759), and its first session
    // is what does: refusing it a seat for that would mean it is never asked.
    signedIn = account.value.accounts.length > 0 || account.value.unchecked === true || account.value.signInNotRequired === true
  }
  const catalogue = await catalogueOf(runtime, deadline)
  const resolved = await reports
  const report = resolved.find((one) => one.runtime === runtime.info.id)
  const limits = report ? modelLimitsOf(report, catalogue, options.unattended ?? false) : null
  return {
    offer: {
      runtime: id,
      models: catalogue?.map((one) => one.id) ?? null,
      efforts: null,
      // Each model's own reasoning levels, read from the same catalogue as
      // `models` — never a session's answer, and never guessed at when the
      // catalogue itself could not be read (`catalogue` is null, and this
      // stays undefined; `reasonAgainst` then has no model to look one up by
      // and falls back to the flat `efforts`, which is also null here). A
      // model whose levels are only a session-wide fallback — never its own
      // declaration (`reasoningLevelsShared`) — is left out of this map
      // entirely, so `reasonAgainst` finds no entry for it and falls back to
      // `efforts` (null) rather than refusing against a reading that may say
      // nothing true about this particular model (#1013).
      ...(catalogue
        ? {
            modelEfforts: new Map(
              catalogue
                .filter((one) => !one.reasoningLevelsShared)
                .map((one) => [one.id, one.reasoningLevels.map((level) => level.id)]),
            ),
          }
        : {}),
      signedIn,
      spent: limits?.spent ?? false,
      spentModels: limits?.spentModels ?? [],
      ...(options.unattended ? { holdUnspecifiedModel: true as const } : {}),
      holds: Object.keys(ctx.runtimes.infoOf(runtime).ceilings ?? {}).filter(isCeilingLevel),
    },
    catalogue,
  }
}

/**
 * The models a runtime offers, or null when it could not say — failing, or
 * not saying within the deadline, which is the same "could not say" here.
 *
 * `listModels` is the picker's question, and a picker would rather draw nothing
 * than an error: the ACP adapter answers it with an empty list when its agent
 * never managed to declare a catalogue. To the chooser empty is "offers none",
 * so a runtime that can tell the two apart is asked the way that does
 * (`knownModels`); any other is asked `listModels`.
 */
const catalogueOf = async (runtime: AgentRuntime, deadline: number): Promise<readonly ModelInfo[] | null> => {
  const read = await within(() => (runtime.knownModels ? runtime.knownModels() : runtime.listModels()), deadline)
  return read.settled === 'value' ? (read.value ?? null) : null
}

const nativeServerOffers = (ctx: HostContext, definition: AgentDefinition, offers: readonly SeatOffer[]): readonly SeatOffer[] => {
  if (definition.runtimeServers === undefined) return offers
  return offers.map(offer => {
    if (offer.unknownRuntime || offer.notInstalled || offer.unavailable || offer.silent != null) return offer
    return ctx.runtimes.resolve({ runtime: offer.runtime }).info.capabilities.nativeServerSelection
      ? offer
      : { ...offer, unavailable: 'This runtime cannot select native servers independently for a conversation.' }
  })
}

/**
 * One Agent's seat plan, for a flow's dry run: the same reads and the same
 * chooser `agent/seat/dry` uses for the whole roster, narrowed to one Agent
 * and the exact seats and grant a flow role names — a role's own `seats:`
 * when it lists any, its machine entry or `prefer` otherwise, held to the
 * narrower of the Agent's ceiling and the role's `grant:`.
 *
 * The compiler supplies the exact roster entry it bound to this role. Its
 * digest, preferred seats and brief therefore describe the same file even
 * when the file changes while the flow preview is being prepared.
 */
export const previewAgent = async (
  ctx: HostContext,
  entry: AgentEntry,
  seats: readonly FlowSeat[],
  grant: CeilingLevel,
  options: { readonly unattended?: boolean; readonly requireHeld?: true; readonly includeCandidateCeilings?: true; readonly starts?: SeatStarts } = {},
): Promise<SeatPlan> => {
  if (!entry.definition || entry.digest === null) return blockedPlan(entry, unusable(entry))
  const machine = await ctx.seating.read()
  // A trigger's arm previews its Seats exactly as its Goal will seat them: under the unattended policy.
  const preferences = ctx.state.state.preferences
  // A front-door start requires a held ceiling whatever this Mac's own preference says: a runtime that cannot hold is passed over here, before Start.
  const unheld = options.requireHeld ? 'refuse' : options.unattended ? unattendedPolicy(preferences) : unheldPolicy(preferences)
  const list = candidatesFor(entry.definition, machine, seats.length ? seats : undefined)
  const need: CeilingNeed = { level: ceilingWithin(entry.definition.ceiling, grant), unheld, ...(options.requireHeld ? { required: true as const } : {}) }
  if ('refused' in list) return blockedPlan(entry, list.refused, 'machine')
  // Preview is deliberate intent. Join a runtime's first launch before its
  // capability preflight; later idle observations stay passive.
  await Promise.all([...new Set([...list.seats, ...entry.definition.prefer].map(seat => seat.runtime))].map(async id => {
    const runtime = ctx.runtimes.get(id)
    if (runtime) await ctx.runtimes.prepareIntent?.(runtime).catch(() => {})
  }))
  const desk = await readDesk(ctx, [...list.seats, ...entry.definition.prefer], { unattended: options.unattended })
  const words = wordsFor(ctx, desk.catalogues, desk.registryNames)
  // A role's own explicit `seats:` reads like `prefer` here: `SeatPlan.from` tells
  // a person "the machine" or "the Agent" chose this list, and a role's own list is
  // the flow author's choice, presented the way an Agent's own `prefer` is.
  const offers = nativeServerOffers(ctx, entry.definition, desk.offers)
  const plan = planSeats(entry, list.seats, offers, words, list.from === 'seats' ? 'prefer' : list.from, need, {
    includeCandidateCeilings: options.includeCandidateCeilings,
  })
  // Planned without it, so nothing nobody chose can pass a candidate over: it is only noted beside the ones that can use it.
  return { ...plan, candidates: plan.candidates.map((candidate) => {
    const offered = options.starts?.[candidate.seat.runtime]
    // With no list read there is nothing to say either way: neither held nor refused.
    if (!offered || !leftToChoose(candidate.seat) || !offers.find(one => one.runtime === candidate.seat.runtime)?.models) return candidate
    const start = startingSeat(candidate.seat, options.starts, offers)
    return { ...candidate, starts: start === candidate.seat ? null
      : { model: start.model!, ...(start.effort ? { effort: start.effort } : {}), label: describeSeat(start, words) } }
  }) }
}
