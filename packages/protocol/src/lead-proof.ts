/**
 * What the person asked for, line by line, and what shows that each line is done.
 *
 * The Lead writes the lines, and which kind of proof each needs, before the work starts. It never writes a mark: a
 * mark is the desk's own record (a check it ran, the files it saw change), another agent's opinion under that agent's
 * name, or the person's word, each on one version of the files. A line with none of these reads "Not shown", so finished work never reads as just "done".
 */
import { arrayOf, isBoolean, isNumber, isObject, isString, literalUnion, optional, ValidationError, type Validator } from './validate.js'

export const LEAD_PROOF_LIMITS = Object.freeze({ lines: 12, textChars: 160, checkChars: 80, nameChars: 80, paths: 8, pathChars: 200, others: 5, whyChars: 200 } as const)

/**
 * `check`: one of the project's checks, run by the desk. `files`: nothing outside the named paths changed, as the desk
 * sees it. `opinion`: another agent reads the change. `look`: the person judges.
 */
export type LeadProofNeed = 'check' | 'files' | 'opinion' | 'look'
export const LEAD_PROOF_NEEDS = ['check', 'files', 'opinion', 'look'] as const satisfies readonly LeadProofNeed[]

/**
 * One line as the Lead writes it: untrusted prose. `check` names a project check and belongs to a `check` line only;
 * `paths` are the files and folders a `files` line lets change, from the top of the project.
 */
export interface LeadProofAsk { readonly text: string; readonly need: LeadProofNeed; readonly check?: string; readonly paths?: readonly string[] }

/** Written by the host alone. `version` is the state of the files it was true of (the commit, or a digest when some are not committed yet): any change makes the mark old. */
export type LeadProofMark =
  | { readonly kind: 'check'; readonly passed: boolean; readonly name: string; readonly version: string; readonly at: number }
  /** `others`: up to five changed files the line did not name; none when it passed. */
  | { readonly kind: 'files'; readonly passed: boolean; readonly others: readonly string[]; readonly version: string; readonly at: number }
  /** `said`: the other agent's reason, untrusted prose. */
  | { readonly kind: 'opinion'; readonly yes: boolean; readonly agent: string; readonly said?: string; readonly version: string; readonly at: number }
  | { readonly kind: 'person'; readonly version: string | null; readonly at: number }
  | { readonly kind: 'waived'; readonly at: number }

export interface LeadProofLine extends LeadProofAsk {
  readonly id: string
  readonly mark?: LeadProofMark
  /** Why the desk's last try showed nothing, in its own words. */
  readonly why?: string
  /** The desk is finding out now. Never stored. */
  readonly running?: true
}

/** `old`: there was a mark, and the change has moved on since. */
export type LeadProofState = 'shown' | 'failed' | 'opinion' | 'against' | 'person' | 'waived' | 'old' | 'missing'

/** How a line reads at the version the files are at now; null when the desk cannot tell. */
export const leadProofState = (line: LeadProofLine, version: string | null): LeadProofState => {
  const mark = line.mark
  if (!mark) return 'missing'
  if (mark.kind === 'waived') return 'waived'
  // The person may vouch for work outside a repository; everything else is true of one version only.
  if (mark.kind === 'person' && mark.version === null && version === null) return 'person'
  if (mark.version === null || version === null || mark.version !== version) return 'old'
  if (mark.kind === 'person') return 'person'
  return mark.kind === 'opinion' ? mark.yes ? 'opinion' : 'against' : mark.passed ? 'shown' : 'failed'
}

/** What a work card carries: its lines, and the version the files are at now; null when the desk cannot tell. */
export interface LeadProof { readonly lines: readonly LeadProofLine[]; readonly version: string | null }

/** Whether somebody still has to do something about a line: nothing shows it yet, or what was found says it is not so.
 * A line shown on files that other work has changed since is not this work's to do again. */
export const leadProofOpen = (line: LeadProofLine): boolean => {
  const state = leadProofState(line, line.mark && 'version' in line.mark ? line.mark.version : null)
  return state === 'missing' || state === 'failed' || state === 'against'
}
/** The count every surface shows. An opinion is not proof and is not counted as such; a line not needed is left out. */
export interface LeadProofCount { readonly shown: number; readonly of: number; readonly opinions: number }
export const leadProofCount = (lines: readonly LeadProofLine[], version: string | null): LeadProofCount => {
  const states = lines.map(line => leadProofState(line, version)).filter(state => state !== 'waived')
  return { shown: states.filter(state => state === 'shown' || state === 'person').length, of: states.length,
    opinions: states.filter(state => state === 'opinion').length }
}
/** "2 of 3 shown". The one count, the same on the card, the list, the digest and the phone. */
export const leadProofWords = (proof: LeadProof): string => {
  const { shown, of } = leadProofCount(proof.lines, proof.version)
  return of ? `${shown} of ${of} shown` : 'Nothing to show'
}

const fail = (path: string, message: string): never => { throw new ValidationError(path, message) }
const words = (max: number): Validator<string> => (value, path = '') => {
  const out = isString(value, path).trim()
  return out && out.length <= max && !/[\u0000-\u001f\u007f-\u009f]/.test(out) ? out : fail(path, `expected one line of text up to ${max} characters`)
}
/** A file or folder inside the project, by its path from the top: never one that leaves it. */
const projectPath: Validator<string> = (value, path = '') => {
  const out = words(LEAD_PROOF_LIMITS.pathChars)(value, path).replace(/^\.\//, '')
  return out && !out.startsWith('/') && !out.split('/').includes('..') ? out : fail(path, 'expected a path inside the project')
}
export const parseLeadProofAsk: Validator<LeadProofAsk> = (value, path = '') => {
  const source = isObject(value, path)
  for (const key of Object.keys(source)) if (!['text', 'need', 'check', 'paths'].includes(key)) fail(path, `unexpected field ${key}`)
  const need = literalUnion(...LEAD_PROOF_NEEDS)(source['need'], `${path}.need`)
  const check = optional(words(LEAD_PROOF_LIMITS.checkChars))(source['check'], `${path}.check`)
  if (check !== undefined && need !== 'check') fail(`${path}.check`, 'only a check line names a check')
  const paths = optional(arrayOf(projectPath))(source['paths'], `${path}.paths`)
  if ((paths !== undefined) !== (need === 'files')) fail(`${path}.paths`, 'a files line names its paths, and no other line does')
  if (paths && (!paths.length || paths.length > LEAD_PROOF_LIMITS.paths)) fail(`${path}.paths`, `expected 1 to ${LEAD_PROOF_LIMITS.paths} paths`)
  return { text: words(LEAD_PROOF_LIMITS.textChars)(source['text'], `${path}.text`), need, ...(check === undefined ? {} : { check }), ...(paths === undefined ? {} : { paths }) }
}
const time: Validator<number> = (value, path = '') => {
  const out = isNumber(value, path)
  return Number.isSafeInteger(out) && out >= 0 ? out : fail(path, 'expected epoch milliseconds')
}
/** The state of the files a mark is true of: a commit, or the desk's digest of one and what changed since. */
export const parseLeadProofVersion: Validator<string> = (value, path = '') => {
  const out = isString(value, path)
  return /^[0-9a-f]{7,64}$/.test(out) ? out : fail(path, 'expected a version')
}
const mark: Validator<LeadProofMark> = (value, path = '') => {
  const source = isObject(value, path), kind = literalUnion('check', 'files', 'opinion', 'person', 'waived')(source['kind'], `${path}.kind`)
  const at = time(source['at'], `${path}.at`)
  if (kind === 'waived') return { kind, at }
  if (kind === 'person') return { kind, at, version: source['version'] === null ? null : parseLeadProofVersion(source['version'], `${path}.version`) }
  const of = parseLeadProofVersion(source['version'], `${path}.version`)
  if (kind === 'opinion') {
    const said = optional(words(LEAD_PROOF_LIMITS.whyChars))(source['said'], `${path}.said`)
    return { kind, at, version: of, yes: isBoolean(source['yes'], `${path}.yes`), agent: words(LEAD_PROOF_LIMITS.nameChars)(source['agent'], `${path}.agent`), ...(said === undefined ? {} : { said }) }
  }
  const passed = isBoolean(source['passed'], `${path}.passed`)
  if (kind === 'check') return { kind, at, version: of, passed, name: words(LEAD_PROOF_LIMITS.checkChars)(source['name'], `${path}.name`) }
  return { kind, at, version: of, passed, others: arrayOf(isString)(source['others'], `${path}.others`).slice(0, LEAD_PROOF_LIMITS.others) }
}
/** A card's proof as the desk sends it, and as its ledger keeps it. */
export const parseLeadProof: Validator<LeadProof> = (value, path = '') => {
  const source = isObject(value, path)
  const lines = arrayOf<LeadProofLine>((one, where = '') => {
    const { id, mark: found, why, running, ...ask } = isObject(one, where)
    const line = isString(id, `${where}.id`)
    if (!/^line-[1-9][0-9]?$/.test(line)) fail(`${where}.id`, 'expected a line id such as line-1')
    return { id: line, ...parseLeadProofAsk(ask, where), ...(found === undefined ? {} : { mark: mark(found, `${where}.mark`) }),
      ...(why === undefined ? {} : { why: words(LEAD_PROOF_LIMITS.whyChars)(why, `${where}.why`) }), ...(running === true ? { running } : {}) }
  })(source['lines'], `${path}.lines`)
  if (!lines.length || lines.length > LEAD_PROOF_LIMITS.lines) fail(`${path}.lines`, `expected 1 to ${LEAD_PROOF_LIMITS.lines} lines`)
  if (new Set(lines.map(line => line.id)).size !== lines.length) fail(`${path}.lines`, 'expected each id once')
  return { lines, version: source['version'] === null ? null : parseLeadProofVersion(source['version'], `${path}.version`) }
}
export const parseLeadProofAsks: Validator<readonly LeadProofAsk[]> = (value, path = '') => {
  const lines = arrayOf(parseLeadProofAsk)(value, path)
  if (!lines.length || lines.length > LEAD_PROOF_LIMITS.lines) fail(path, `expected 1 to ${LEAD_PROOF_LIMITS.lines} lines`)
  if (new Set(lines.map(line => line.text.toLowerCase())).size !== lines.length) fail(path, 'expected each line once')
  return lines
}
