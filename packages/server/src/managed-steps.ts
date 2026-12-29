import { findingWord, moreLeft, shownOutcome } from '@harnessdesk/client/views'
import {
  answerEffect, attemptDestination, attemptLabel, attemptLanding, changeStart, flowStepOf, landedNote, mergeQuestion, personAnswerWords, sameCandidate,
  type FlowExecution, type FlowStep, type GoalView, type Intent, type ReviewCandidate,
} from '@harnessdesk/protocol'

import type { CommandIo, HostConnection } from './managed-commands.js'
import { printable } from './managed-commands.js'

/**
 * `harnessdesk-host steps`: the window's question for a step a Flow addressed to a person, for a machine with no window.
 * It offers what `PersonStepDialog` offers and answers through the same calls, so a Team there can be finished.
 *
 * A step is the person's to decide, a merge above all. So it is asked only at a terminal, and never at one that a
 * program of the host opened: an agent can open a terminal of its own, and one told to "get this merged" would find
 * this command. That stops an accident, not a program that means to: the agents run as the same user.
 */

export const STEPS_USAGE = `  steps                     Steps of a Team that wait for your answer
  steps answer [id]         Read a step and answer it, as in the window. Only at a terminal`

export type StepsHost = Pick<HostConnection, 'call'>

interface WaitingStep {
  readonly id: string
  readonly view: GoalView
  readonly run: FlowExecution
  readonly card: Intent
  readonly step: FlowStep
}

interface Choice {
  readonly title: string
  readonly desc?: string | undefined
  /** The question before anything is written, in full: what it changes, and where. */
  readonly confirm: string
  readonly done: string
  /** The commit it has the host merge, if it does. */
  readonly merges?: string
  /** What more is asked once it is chosen, before the question that writes. */
  readonly more?: () => Promise<void>
  readonly answer: () => Promise<unknown>
}

const LINES_SHOWN = 60
const UNPRINTED = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u
const yes = (answer: string) => /^y(es)?$/i.test(answer.trim())
const short = (sha: string): string => sha.slice(0, 7)
/** Short enough to read in a command, and long enough to name one commit in any repository. */
const exact = (sha: string): string => sha.slice(0, 16)
const folderOf = (view: GoalView): string => view.board.cwd ?? view.board.root

const columnsTaken = (text: string): number => [...text].reduce((sum, one) => sum + (one.codePointAt(0)! < 0x80 ? 1 : 2), 0)
/**
 * A line in pieces that each fit the terminal. A line the terminal folds by itself goes on in its first column, where
 * only this command's own words may stand. Outside ASCII a character may take two columns, so each counts as two.
 */
const folded = (line: string, columns: number): readonly string[] => {
  const pieces: string[] = []
  let piece = '', used = 0, space = 0
  for (const one of line) {
    const wide = columnsTaken(one)
    if (used + wide > columns) {
      // After the last space, unless that leaves most of the line empty.
      const at = space > columns / 2 ? space : piece.length
      pieces.push(piece.slice(0, at))
      piece = piece.slice(at)
      used = columnsTaken(piece)
      space = 0
    }
    piece += one
    used += wide
    if (one === ' ') space = piece.length
  }
  return [...pieces, piece]
}
const NARROWEST = 40
const columnsOf = (io: CommandIo): number => io.columns || 80
/** A name or a title inside a line of this command's own, cut so that the line, `beside` columns longer, is not folded. */
const brief = (io: CommandIo, text: string, beside = 34): string => {
  const [first, ...rest] = folded(printable(text, 400), columnsOf(io) - beside)
  return rest.length > 0 ? `${first!.trimEnd()}…` : first!
}
/**
 * A branch as Git has it. One with a character that is not seen, or that another spelling prints alike, can pass for
 * another branch, so such a name is spelled out: a merge is agreed to by it.
 */
const branchName = (name: string): string =>
  /^[\x21-\x7e\p{L}\p{M}\p{N}]+$/u.test(name) && !/\p{Default_Ignorable_Code_Point}/u.test(name) && name.normalize('NFC') === name ? name : name.replace(/[^\x21-\x7e]/gu, one => `\\u{${one.codePointAt(0)!.toString(16)}}`)

/** A Team's own branch is named by a long id; its first eight characters tell one from another. */
const shortLane = (name: string): string => name.replace(/^(?:harnessdesk\/)?(lane-[0-9a-f]{8})-[0-9a-f-]{27}$/i, '$1')

/** Words an agent or a Flow wrote, each line behind a mark of its own, so that none can pass for one this command wrote. */
const relayed = (io: CommandIo, text: string, more: string): string => {
  const lines = text.trim().split(/\r\n|[\r\n]/).flatMap(one => folded(one.replaceAll('\t', '  ').replace(new RegExp(UNPRINTED, 'gu'), ''), columnsOf(io) - 8))
  const shown = lines.slice(0, LINES_SHOWN).map(one => `    | ${one}\n`).join('')
  return lines.length > LINES_SHOWN ? `${shown}    (${lines.length - LINES_SHOWN} more lines: ${more})\n` : shown
}

/** A Git command to copy, or null for a folder whose name does not print as it is. */
const gitCommand = (folder: string, words: string): string | null =>
  UNPRINTED.test(folder) ? null : `git -C ${/^[\w/.@%+=:,-]+$/.test(folder) ? folder : `'${folder.replaceAll("'", `'\\''`)}'`} ${words}`

const waitingSteps = async (host: StepsHost): Promise<readonly WaitingStep[]> => {
  const [views, runs] = await Promise.all([host.call('goal/list', {}), host.call('flow/executions', { active: true })])
  const found: WaitingStep[] = []
  for (const one of runs) {
    const view = views.find(each => each.goal.id === one.team)
    if (!view) continue
    const run = await host.call('flow/execution', { run: one.id })
    for (const card of view.board.intents) {
      const step = card.state === 'open' || card.state === 'claimed' ? flowStepOf(card, undefined, [run]) : null
      if (step?.kind === 'person' && step.live) found.push({ id: `${one.team.replace(/^goal-/, '').slice(0, 8)}-${card.id}`, view, run, card, step })
    }
  }
  return found
}

const heading = (io: CommandIo, one: WaitingStep, title = one.card.title): string =>
  `${brief(io, title, 18)}\n    ${printable(folderOf(one.view), 400)}\n    Team: ${brief(io, one.view.goal.sentence, 12)}\n`

const listed = (io: CommandIo, steps: readonly WaitingStep[]): string => steps.length === 0 ? 'No step of a Team waits for your answer.\n'
  : `${steps.map(one => `  ${one.id}  ${heading(io, one)}`).join('')}Read one and answer it with "harnessdesk-host steps answer ${steps.length === 1 ? steps[0]!.id : '<id>'}".\n`

/** One by its id as listed, or by the longer one `harnessdesk waiting` gives; the only one when none is named. */
const pick = (steps: readonly WaitingStep[], id: string | undefined): WaitingStep => {
  const found = id === undefined ? steps : steps.filter(one => one.id === id || `card:${one.view.goal.id}:${one.card.id}` === id)
  if (found.length === 1) return found[0]!
  if (steps.length === 0) throw new Error('No step of a Team waits for your answer.')
  if (found.length === 0) throw new Error('No waiting step has that id. "harnessdesk-host steps" shows them.')
  throw new Error(id === undefined ? 'More than one step waits. Name one by its id: "harnessdesk-host steps" shows them.'
    : 'More than one step has that id. Name it by the id "harnessdesk waiting" gives.')
}

const recorded = (title: string) => ({ confirm: `Answer "${title}"? It cannot be changed afterwards.`, done: `Answered: ${title}.` })

/** What the card asks and what the work before it said, for either kind of step. */
const context = (io: CommandIo, one: WaitingStep, attempts: readonly number[], title?: string): string => {
  const more = (card: number) => `harnessdesk card show ${one.view.goal.id} ${card}`
  // The last paragraph tells an agent which tool ends its card. A person answers below instead.
  const detail = one.card.detail?.replace(/\n*Finish this with complete_claim [^\n]*\s*$/, '').trim()
  let text = `\n${heading(io, one, title)}${detail ? relayed(io, detail, more(one.card.id)) : ''}`
  for (const before of one.view.board.intents) {
    if (!one.card.dependsOn.includes(before.id) || attempts.includes(before.id)) continue
    const said = before.handoff || before.note
    text += `\n  ${brief(io, before.title)}${before.outcome ? `: ${printable(shownOutcome(before, flowStepOf(before, undefined, [one.run])?.kind === 'person')!, 24)}` : ''}\n${said ? relayed(io, said, more(before.id)) : ''}`
  }
  return text
}

/** Which findings the answer leaves open, since the card only counts them. One that cannot be read is said, and left to the person. */
const findingsLeft = async (host: StepsHost, io: CommandIo, one: WaitingStep): Promise<string> => {
  if (!one.run.findings) return ''
  const page = await host.call('finding/list', { goal: one.view.goal.id, run: one.run.id, filter: 'open' }).catch(() => null)
  if (!page) return '\nThe findings that are still open could not be read.\n'
  if (page.rows.length === 0 && !page.problem) return ''
  const rows = page.rows.map(each => {
    const word = findingWord(each)
    return `    ${word}: ${brief(io, each.title.trim() || 'Untitled finding', word.length + 6)}\n${each.anchor ? `      ${brief(io, `${each.anchor.path}:${each.anchor.line}`, 6)}\n` : ''}`
  })
  return `\n  Findings still open\n${page.problem ? relayed(io, page.problem, '') : ''}${rows.join('')}${page.next ? `    ${moreLeft(page)}\n` : ''}`
}

/** A step answered with one of its words: a plan's approval, a decision. */
const plainChoices = async (host: StepsHost, io: CommandIo, one: WaitingStep): Promise<readonly Choice[]> => {
  io.write(`${context(io, one, [])}${await findingsLeft(host, io, one)}`)
  let feedback = ''
  const more = async () => { feedback = (await io.ask('Feedback for the step that follows, or Enter for none: ')).trim() }
  const flow = one.run.document.format === 'agents' ? one.run.document.flow : null
  return (one.step.outcomes.length > 0 ? one.step.outcomes : [null]).map(outcome => {
    const words = outcome === null ? { title: 'Mark done' } : personAnswerWords(outcome, null)
    return { ...words, desc: words.desc ?? (flow ? answerEffect(flow, one.card.role ?? '', outcome, one.run.state) : undefined), ...recorded(words.title), more,
      answer: () => host.call('team/intent', { room: one.view.goal.id, id: one.card.id, action: 'done', ...(outcome === null ? {} : { outcome }), ...(feedback ? { context: feedback } : {}) }) }
  })
}

const checksOf = async (host: StepsHost, io: CommandIo, room: string, evidence: readonly string[]): Promise<readonly string[]> =>
  (await host.call('evidence/board', { room })).cards.flatMap(card => card.facts).map(view => view.record)
    .flatMap(({ id, fact }) => evidence.includes(id) && fact.kind === 'check' ? [`${brief(io, fact.name)} ${fact.timedOut ? 'timed out' : fact.exit === 0 ? 'passed' : 'failed'}`] : [])

/** A step that answers for one attempt, and may merge it: which attempt, where it goes, and what can be said of it. */
const attemptChoices = async (host: StepsHost, io: CommandIo, one: WaitingStep): Promise<readonly Choice[]> => {
  const { run, card, step, view } = one
  const folder = folderOf(view)
  const candidates = await host.call('flow/review/candidates', { run: run.id, card: card.id })
  const label = (candidate: ReviewCandidate) => attemptLabel(run, candidates, candidate.card)
  const refs = step.outcomes.includes('merged') ? await host.call('git/refs', { root: folder }).catch(() => null) : null
  io.write(context(io, one, candidates.map(each => each.card), step.outcomes.includes('merged') ? mergeQuestion(card.title, refs, candidates) : undefined))
  if (candidates.length === 0) throw new Error('No attempt can be picked yet. Look again in a moment.')
  for (const each of candidates) {
    const attempt = view.board.intents.find(intent => intent.id === each.card)
    const said = attempt?.handoff || attempt?.note
    io.write(`\n  ${label(each)}${each.holder ? ` by ${brief(io, each.holder)}` : ''}${each.recommended ? ', picked by the review' : ''}${step.unchanged && each.unchanged ? ', no changes' : ''}\n${
      said ? relayed(io, said, `harnessdesk card show ${view.goal.id} ${each.card}`) : ''}`)
  }
  let picked = candidates[0]!
  if (candidates.length > 1) {
    const typed = (await io.ask(`\nWhich attempt? [${candidates.map(each => label(each).replace('Attempt ', '')).join('/')}], or Enter to leave it: `)).trim().toUpperCase()
    const chosen = candidates.find(each => label(each).toUpperCase() === `ATTEMPT ${typed}`)
    if (!chosen) return []
    picked = chosen
  }

  const outcomes = picked.outcomes ?? step.outcomes
  const { destination, landed } = refs && outcomes.includes('merged') ? attemptDestination(refs, picked) : { destination: null }
  const { landsOn, sameCommit, nothingToMerge } = attemptLanding(refs, candidates, picked, destination, landed)
  const into = destination && branchName(destination.branch)
  const what = short(picked.at)
  const target = picked.reviewTarget
  // With part of it landed, the destination's tip would leave that part out of the comparison.
  const began = landed ? landed.since : destination?.already && !target && !sameCommit ? changeStart(run, [...view.members, ...(view.pastMembers ?? [])], destination.branch) : null
  const from = target?.baseTip ?? (destination && !nothingToMerge && !landed ? landsOn : began)
  const checks = picked.evidence.length > 0 ? await checksOf(host, io, view.goal.id, picked.evidence).catch(() => ['what was recorded could not be read']) : []
  const has = nothingToMerge || (landsOn !== null && into !== undefined && (await host.call('git/isAncestor', { root: folder, ancestor: picked.at, descendant: landsOn }).catch(() => null))?.ancestor === true)
  // Only what the attempt adds: a destination that moved on since is not shown as work taken away. With no commit to
  // compare with, or on a destination that has it already, the commit is shown by itself and called no more than that.
  const compared = from && from !== picked.at && (!has || from !== landsOn)
  const change = gitCommand(folder, compared ? `diff ${exact(from)}...${exact(picked.at)}` : `show ${exact(picked.at)}`)
  io.write(`${candidates.length > 1 ? `\n  ${label(picked)}\n` : ''}    Commit:  ${what} on ${brief(io, branchName(picked.branch ?? 'no branch'), 26)}\n${
    target ? `    Reviewed: ${brief(io, `${target.repository} #${target.number}, against ${target.baseRef}`)}\n` : ''}${
    destination ? `    Into:    ${brief(io, into!, 32)}, now at ${landsOn ? short(landsOn) : 'no commit'}\n${has ? `             It has ${what} already.\n` : ''}` : ''}${
    checks.map(one => `    Check:   ${one}\n`).join('')}${change ? `    ${compared ? 'Change:  ' : 'Read it: '}${change}\n` : ''}`)
  if (sameCommit) io.write('\nEvery attempt is the same commit, so none changed a file. Choose by what each one answered.\n')
  else if (from === picked.at) io.write('\nThe Team began from this commit, so the attempt changed no file.\n')
  else if (!compared && change) io.write(`\n${destination?.already ? 'The commit the Team began from could not be confirmed' : 'There is none to compare the whole change with'}, so that command shows the last commit alone.\n`)
  if (landed && !nothingToMerge) {
    const there = landed.apart ? gitCommand(folder, `diff ${exact(landed.since)}...${exact(landed.at)}`) : null
    io.write(`\n${landedNote({ ...landed, branch: brief(io, into!) }, label(picked), change ? 'That command shows the whole change.' : '').trimEnd()}\n${there ? `    Show ${short(landed.at)}: ${there}\n` : ''}`)
  }
  if (picked.unreviewed) io.write(`\nThe review approved ${short(picked.unreviewed.approved)}, but ${brief(io, shortLane(branchName(picked.branch ?? 'the branch')))} has moved to ${what} since. No reviewer has read ${what}.\n`)
  io.write(await findingsLeft(host, io, one))

  /** The person was shown one commit, so only that one is answered for. */
  const decide = async (verdict: string, merge = false): Promise<void> => {
    const fresh = (await host.call('flow/review/candidates', { run: run.id, card: card.id })).find(each => sameCandidate(each, picked))
    if (!fresh) throw new Error('This step or its attempt changed. Nothing was answered. Look at it again.')
    await host.call('flow/review/decide', { run: run.id, card: card.id, candidate: fresh.id, verdict,
      ...(verdict === 'merged' ? { expectedBranch: destination!.branch } : {}), ...(merge ? { merge } : {}) })
  }
  const choices: Choice[] = []
  for (const outcome of outcomes) {
    const words = personAnswerWords(outcome, { attempt: label(picked), destination: destination && { ...destination, branch: into! }, ...(landed ? { landed: { ...landed, branch: into! } } : {}) })
    if (outcome !== 'merged') choices.push({ ...words, ...recorded(words.title), answer: () => decide(outcome) })
    else if (!destination) io.write(refs ? `\n${refs.branch === null ? 'No branch is checked out in the project’s folder' : `${brief(io, branchName(refs.branch))} is checked out in the project’s folder`}, and there is no base branch to merge into. Check out the branch it merges into there, then look at this step again.\n`
      : '\nWhere this would merge could not be read, so it cannot be merged from here.\n')
    else if (nothingToMerge) {
      const title = sameCommit ? `Choose ${label(picked)}` : destination.already ? words.title : 'I merged it'
      choices.push({ title, desc: (destination.already || landed?.whole) && !sameCommit ? words.desc : `${into} already has it. Records merged.`, confirm: `Record that ${into} has ${what}? It cannot be changed afterwards.`, done: `Answered: ${title}. ${into} has ${what}.`, answer: () => decide(outcome) })
    } else {
      choices.push({ ...words, confirm: `Merge ${what} into ${into}?`, done: `Merged. ${into} has ${what}.`, merges: picked.at, answer: () => decide(outcome, true) },
        { title: 'I merged it', desc: `Records merged once ${into} is seen to have it.`, confirm: `Record that ${into} has ${what}? It cannot be changed afterwards.`, done: `Answered: I merged it. ${into} has ${what}.`, answer: () => decide(outcome) })
    }
  }
  if (picked.unreviewed) choices.push({ title: 'Review again', desc: 'The reviewer reads the branch as it is now. This step opens again after an approval.', confirm: 'Send the branch back to the reviewer, as it is when it is read?', done: 'Sent back to the reviewer.', answer: () => host.call('flow/review/again', { run: run.id, card: card.id }) })
  return choices
}

const statusOf = (host: StepsHost, folder: string) => host.call('git/status', { root: folder }).catch(() => null)

/** What a merge of `at` that stopped on its conflicts leaves to the person, since the window's Changes is not there to say it. */
const afterStoppedMerge = async (host: StepsHost, folder: string, at: string): Promise<string> => {
  const status = await statusOf(host, folder)
  const abort = gitCommand(folder, 'merge --abort')
  return status?.concluding !== 'merge' || status.mergeHead !== at ? '' :
    `\nA merge is under way in ${printable(folder, 400)}. Settle its files there and commit, then answer this step with "I merged it".${abort ? ` To take the merge back instead: ${abort}` : ''}`
}

/** A refusal can name a file, a folder or a branch, so a long one is marked as an agent's words are. */
const plainly = (host: StepsHost, io: CommandIo): StepsHost => ({ call: async (method, params) => {
  try { return await host.call(method, params) }
  catch (error) {
    const said = printable(error instanceof Error ? error.message : String(error), 800)
    throw new Error(columnsTaken(said) > columnsOf(io) ? `The host said:\n${relayed(io, said, '').trimEnd()}` : said)
  }
} })

export const stepsCommand = async ({ host: running, io, args, openedByHost }: {
  readonly host: StepsHost
  readonly io: CommandIo
  readonly args: readonly string[]
  /** Whether a program of the host, an agent say, opened this terminal. */
  readonly openedByHost: () => Promise<boolean>
}): Promise<number> => {
  const [verb, id] = args
  const host = plainly(running, io)
  if ((verb !== undefined && verb !== 'answer') || args.length > 2) throw new Error(`Usage: harnessdesk-host <command>\n\n${STEPS_USAGE}`)
  if (verb === undefined) { io.write(listed(io, await waitingSteps(host))); return 0 }
  if (!io.interactive) throw new Error('Run this in a terminal. A step is answered by a person, never by a script.')
  if (columnsOf(io) < NARROWEST) throw new Error(`This terminal is too narrow to tell the agents' words from this command's. Make it at least ${NARROWEST} columns wide.`)
  if (await openedByHost()) throw new Error('A program of this host opened this terminal, so an agent could be at it. Answer from a terminal of your own, or in the window.')
  const one = pick(await waitingSteps(host), id)
  // As on the board: a review step that names no answer has no attempt to judge, only an end.
  const choices = await ((one.step.review && one.step.outcomes.length > 0) || one.step.unchanged ? attemptChoices : plainChoices)(host, io, one)
  const left = 'Nothing was answered. The step still waits.\n'
  if (choices.length > 0) io.write(`\n${choices.map((each, index) => `  ${index + 1}. ${printable(each.title, 200)}${each.desc ? `\n     ${printable(each.desc, 400)}` : ''}\n`).join('')}\n`)
  const typed = choices.length === 0 ? '' : (await io.ask(`Your answer [1-${choices.length}], or Enter to leave it: `)).trim()
  const choice = /^\d{1,3}$/.test(typed) ? choices[Number(typed) - 1] : undefined
  await choice?.more?.()
  if (!choice || !yes(await io.ask(`${printable(choice.confirm, Infinity)} [y/N] `))) { io.write(left); return 1 }
  // A merge that is under way already is the person's own, and not this command's to give advice on.
  const before = choice.merges ? await statusOf(host, folderOf(one.view)) : null
  try { await choice.answer() }
  catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}${choice.merges && before && !before.concluding ? await afterStoppedMerge(host, folderOf(one.view), choice.merges) : ''}`)
  }
  io.write(`${printable(choice.done, Infinity)}\n`)
  return 0
}
