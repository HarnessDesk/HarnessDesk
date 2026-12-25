import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import {
  actionLabel,
  CONSENT_MODE_TITLES,
  consentModeAllowed,
  type ConsentMode,
  type ConsentPolicyDecline,
  type ConsentPolicyPropose,
  type ConsentPolicyRow,
  type ConsentPolicySet,
  type ConsentPolicyView,
  type ConsentProposeResult,
  type PluginAction,
  type PluginInstance,
  type PluginReviewStep,
  type PluginReviewStepChoice,
  type PluginSource,
} from '@harnessdesk/protocol'

import { repositoryRoot } from '../worktree.js'
import { cellMode, UnreadablePolicyError, type ConsentBinding, type ConsentCell, type ConsentPolicyStore } from './store.js'

/**
 * Settings › Lead's table of plugin actions for one project: a row for every
 * action an installed plugin declares — there is no built-in list — with the
 * mode in force there. The person sets each row; until they do, the plugin's
 * declared default applies. A Lead may propose a mode for a row, which waits
 * beside it until the person applies or declines it.
 */

/** Whether a folder sits in a git checkout: a `.git` in it or in a folder above it. Read from disk, not from git. */
const inCheckout = async (folder: string): Promise<boolean> => {
  for (let at = folder; ; at = dirname(at)) {
    if (await lstat(join(at, '.git')).then(() => true, () => false)) return true
    if (dirname(at) === at) return false
  }
}

/**
 * The key a project is kept under: the main checkout of a repository, so every worktree of it shares one table; for a
 * folder outside git, the folder as the disk spells it, so two spellings of one folder share one table too. Null when
 * there is no telling: a folder that is not there, or a checkout git could not read twice running — never the folder
 * the conversation happened to be in, which would start a second table for the same project.
 */
export const consentProject = async (folder: string): Promise<string | null> => {
  // The disk's own spelling — `realpath` asks the file system, which answers with each name as stored.
  const real = await realpath(folder).catch(() => null)
  if (real === null) return null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const root = await repositoryRoot(real).catch(() => null)
    if (root) return root
  }
  return (await inCheckout(real)) ? null : real
}

const NO_PROJECT = 'The host could not tell which project this folder belongs to, so it has no table of steps.'

/** A project's key, or the reason there is none. */
const requireProject = async (folder: string): Promise<string> => {
  const project = await consentProject(folder)
  if (project === null) throw new Error(NO_PROJECT)
  return project
}

/** Stable JSON: keys sorted at every level, so the same value always reads the same. */
const stable = (value: unknown): string =>
  Array.isArray(value) ? `[${value.map(stable).join(',')}]`
    : typeof value === 'object' && value !== null
      ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(',')}}`
      : JSON.stringify(value) ?? 'null'

/**
 * What a lasting yes for one action is tied to: where the plugin came from, and the code that takes the step — the
 * version its manifest names, and for a package from npm the version installed and its integrity — with the tools
 * and commands that claim the action and the action exactly as it declares it. A change to any of them reads the Act as Ask.
 * A plugin from a local folder has no integrity to check: its code can be edited in place, and its choices hold until
 * its manifest's version changes (`docs/extending.md`).
 */
export const consentBinding = (plugin: PluginInstance, action: PluginAction): ConsentBinding => {
  const source = plugin.identity.source
  const jobs = plugin.contributions.flatMap(entry => entry.kind === 'job' && entry.flowAction === action.id ? [entry.name] : []).sort()
  const tools = plugin.contributions.flatMap((entry) => entry.kind === 'tool' && entry.action === action.id ? [entry.name] : []).sort()
  const commands = plugin.contributions.flatMap(entry => entry.kind === 'command' && entry.action === action.id ? [entry.name] : []).sort()
  return {
    source: stable(source),
    digest: createHash('sha256').update(stable({
      id: action.id, sentence: action.sentence, undoable: action.undoable, audience: action.audience,
      defaultMode: action.defaultMode, fromNowOn: action.fromNowOn,
      tools,
      ...(commands.length ? { commands } : {}),
      ...(jobs.length ? { jobs } : {}),
      version: plugin.identity.version ?? null,
      ...(source.kind === 'npm' ? { installed: source.version ?? null, integrity: source.integrity ?? null } : {}),
    })).digest('base64url'),
  }
}

/** A package being reviewed, before any of its code is on this desk. */
export interface ReviewedPackage {
  readonly id: string
  readonly version?: string
  readonly source: PluginSource
  readonly actions: readonly PluginAction[]
}

interface InstalledStep { readonly plugin: PluginInstance; readonly action: PluginAction }
/** The installed copy's steps, by id. */
type InstalledSteps = ReadonlyMap<string, InstalledStep>

/** Whether the tools that take a plugin's steps are known: one that is off or failed reports none. */
const toolsKnown = ({ state }: PluginInstance): boolean => state.type === 'active'

/** The mode a choice means for the installed copy. An Act given at its source is taken to hold for one whose tools are not known: it would once it runs. */
const inForce = (cell: ConsentCell, { plugin, action }: InstalledStep): ConsentMode => {
  const mode = typeof cell === 'string' || toolsKnown(plugin) ? cellMode(cell, consentBinding(plugin, action))
    : cell.source === stable(plugin.identity.source) ? 'act' : 'ask'
  return consentModeAllowed(action, mode) ? mode : 'ask'
}

/**
 * Whether a lasting yes would hold for a package that is only being reviewed. What it is tied to includes the tools
 * that take the step, which are known once the plugin runs. So where nothing known differs the yes is taken to hold:
 * the review never says a step waits when it may start by itself. `unsure` where the code can have changed at the same
 * source; a commit, and an npm version with its integrity, name one package.
 */
const heldAct = (cell: ConsentCell, next: ReviewedPackage, action: PluginAction, installed: InstalledStep | undefined): 'no' | 'yes' | 'unsure' => {
  if (typeof cell === 'string' || cell.source !== stable(next.source)) return 'no'
  // Known to be given to the copy that is installed: a version or a declaration that differs from that one's ends it.
  if (installed && toolsKnown(installed.plugin) && inForce(cell, installed) === 'act' &&
    (installed.plugin.identity.version !== next.version || stable(installed.action) !== stable(action))) return 'no'
  return next.source.kind === 'git' || (next.source.kind === 'npm' && next.source.integrity !== undefined) ? 'yes' : 'unsure'
}

/** Why a mode cannot be set for an action, as the table's refusal says it; null where it can. */
const notOffered = (action: PluginAction, mode: ConsentMode, verb: 'set' | 'proposed'): string | null =>
  consentModeAllowed(action, mode) ? null
    : mode === 'act'
      ? verb === 'set'
        ? `“${actionLabel(action.sentence)}” is asked about every time: its plugin does not allow a lasting yes for it.`
        : `“${actionLabel(action.sentence)}” is asked about every time; Act cannot be proposed for it.`
      : `“${actionLabel(action.sentence)}” cannot be undone, so Observe is not offered for it: a dry run is left to the plugin, and nothing would put it right if it went ahead.`

/** How each step starts, and nothing else of a review: what the person agrees to. */
const outcome = (steps: readonly PluginReviewStep[]): string =>
  JSON.stringify(steps.map(({ action, mode, chosen }) => [action.id, mode, chosen.filter((choice) => choice.mode !== mode).map((choice) => [choice.project, choice.mode])]))

/** As many reviews as the plugin host keeps (`#reviewCalls`). */
const REVIEWS_KEPT = 64

export class ConsentPolicy {
  readonly #store: ConsentPolicyStore
  readonly #plugins: () => readonly PluginInstance[]
  /** Choices being made: git may take a while to say which project one is for. */
  readonly #setting = new Set<Promise<unknown>>()
  /** What each review said of the steps, by the id the install gives back. */
  readonly #reviews = new Map<string, { readonly next: ReviewedPackage; readonly installed: InstalledSteps; readonly said: string }>()

  constructor(store: ConsentPolicyStore, plugins: () => readonly PluginInstance[]) {
    this.#store = store
    this.#plugins = plugins
  }

  async view(folder: string): Promise<ConsentPolicyView> {
    const project = await requireProject(folder)
    const { chosen, proposals, askUnchosen } = await this.#store.project(project)
    const rows: ConsentPolicyRow[] = []
    for (const plugin of this.#plugins()) {
      for (const action of plugin.actions ?? []) {
        const cell = chosen[plugin.identity.id]?.[action.id]
        // An Act given to the plugin as it was then reads as Ask once it is installed from elsewhere or says otherwise.
        const picked = cell === undefined ? undefined : cellMode(cell, consentBinding(plugin, action))
        // After a table that could not be read, a row the person has not chosen since is asked about.
        const mode: ConsentMode = picked === undefined ? (askUnchosen ? 'ask' : action.defaultMode) : consentModeAllowed(action, picked) ? picked : 'ask'
        const proposed = proposals[plugin.identity.id]?.[action.id]
        rows.push({
          plugin: plugin.identity.id,
          pluginName: plugin.identity.name,
          action,
          mode,
          chosen: picked !== undefined,
          ...(mode === 'act' && typeof cell === 'object' && cell.at !== undefined ? { standingAt: cell.at } : {}),
          ...(proposed !== undefined && proposed !== mode ? { proposed } : {}),
        })
      }
    }
    rows.sort((a, b) => a.pluginName.localeCompare(b.pluginName) || actionLabel(a.action.sentence).localeCompare(actionLabel(b.action.sentence)))
    return { project, rows }
  }

  /**
   * How each step of a package would start here, before it is installed or updated. Its default holds where the person
   * chose nothing. What they chose is kept by the plugin's id, also after an uninstall, so it decides again where it
   * still applies, in whichever project that was. `review`: the id the install that follows is held to (`checkReview`).
   */
  async review(next: ReviewedPackage, review?: string): Promise<readonly PluginReviewStep[]> {
    const installed = new Map(next.actions.flatMap(({ id }) => { const found = this.#find(next.id, id); return found ? [[id, found] as const] : [] }))
    const steps = await this.#steps(next, installed)
    if (review !== undefined) {
      for (const old of [...this.#reviews.keys()].slice(0, Math.max(0, this.#reviews.size - REVIEWS_KEPT + 1))) this.#reviews.delete(old)
      this.#reviews.set(review, { next, installed, said: outcome(steps) })
    }
    return steps
  }

  /**
   * Throws when a step would start another way now than the review said: a choice was made for it since, one still being
   * made counted in. Throws as well for a review no longer kept, since nothing can say what it said. The installed
   * copy counts as it was then, so one that only stopped or started since changes nothing; the plugin host holds the
   * install to the copy itself.
   */
  async checkReview(review: string): Promise<void> {
    const shown = this.#reviews.get(review)
    if (!shown) throw new Error('HarnessDesk no longer has the review you answered, so nothing was installed. Read it again before installing.')
    await Promise.allSettled(this.#setting)
    if (outcome(await this.#steps(shown.next, shown.installed)) !== shown.said) {
      throw new Error('How its steps start changed after this was shown to you, so nothing was installed. Read it again before installing.')
    }
  }

  async #steps(next: ReviewedPackage, copy: InstalledSteps): Promise<readonly PluginReviewStep[]> {
    const { chosen, askUnchosen } = await this.#store.plugin(next.id)
    return next.actions.map((action) => {
      const mode: ConsentMode = askUnchosen ? 'ask' : action.defaultMode
      const installed = copy.get(action.id)
      const choices = [...chosen].flatMap(([project, cells]): PluginReviewStepChoice[] => {
        const cell = Object.hasOwn(cells, action.id) ? cells[action.id] : undefined
        if (cell === undefined) return []
        const picked: ConsentMode = typeof cell === 'string' ? cell : 'act', act = picked === 'act' ? heldAct(cell, next, action, installed) : 'no'
        const holds = consentModeAllowed(action, picked) && (picked !== 'act' || act !== 'no')
        const now: ConsentMode = holds ? picked : 'ask'
        const was = installed && inForce(cell, installed), unsure = now === 'act' && act === 'unsure'
        if (now === mode && !unsure && (was === undefined || was === now)) return []
        return [{ project, mode: now, ...(was !== undefined ? { was } : {}), ...(holds ? {} : { lapsed: picked }), ...(unsure ? { unsure: true as const } : {}) }]
      })
      return { action, mode, chosen: choices.sort((a, b) => a.project.localeCompare(b.project)) }
    })
  }

  set(input: ConsentPolicySet): Promise<ConsentPolicyView> {
    const run = this.#set(input), done = (): void => { this.#setting.delete(run) }
    this.#setting.add(run)
    run.then(done, done)
    return run
  }

  async #set(input: ConsentPolicySet): Promise<ConsentPolicyView> {
    const project = await requireProject(input.project)
    const found = this.#find(input.plugin, input.action)
    if (!found) throw new Error('No installed plugin declares that action.')
    const { plugin, action } = found
    const refused = input.mode === null ? null : notOffered(action, input.mode, 'set')
    if (refused !== null) throw new Error(refused)
    await this.#store.set(project, input.plugin, input.action, input.mode, consentBinding(plugin, action))
    return this.view(project)
  }

  /** The mode the gate applies: the person's choice for the row, an Act only while it matches the plugin as it is now. */
  async modeFor(project: string, plugin: string, action: PluginAction): Promise<ConsentMode | undefined> {
    const instance = this.#plugins().find((candidate) => candidate.identity.id === plugin)
    return this.#store.modeFor(project, plugin, action.id, instance ? consentBinding(instance, action) : null)
  }

  /** The person's "from now on" on a card: Act for this row, tied to the plugin as it is now. */
  async standing(project: string, plugin: string, action: PluginAction, recheck?: () => Promise<void>): Promise<void> {
    const instance = this.#plugins().find((candidate) => candidate.identity.id === plugin)
    if (!instance) throw new Error('The plugin that asked is not installed any more.')
    await this.#store.set(project, plugin, action.id, 'act', consentBinding(instance, action), recheck)
  }

  /** A Lead's suggestion. It changes no mode: the row shows it until the person applies or declines it. */
  async propose(input: ConsentPolicyPropose): Promise<ConsentProposeResult> {
    const project = await requireProject(input.project)
    const action = this.#find(input.plugin, input.action)?.action
    if (!action) return { outcome: 'refused', reason: 'unknown', note: 'No installed plugin declares that action.' }
    const refused = notOffered(action, input.mode, 'proposed')
    if (refused !== null) return { outcome: 'refused', reason: 'not-allowed', note: refused }
    const view = await this.view(project)
    const row = view.rows.find((candidate) => candidate.plugin === input.plugin && candidate.action.id === input.action)
    if (row?.mode === input.mode) return { outcome: 'same', note: `“${actionLabel(action.sentence)}” is already ${modeWord(input.mode)} in this project.` }
    try {
      await this.#store.propose(project, input.plugin, input.action, input.mode)
    } catch (error) {
      if (error instanceof UnreadablePolicyError) return { outcome: 'refused', reason: 'unreadable', note: error.message }
      throw error
    }
    return { outcome: 'created', note: `Proposed ${modeWord(input.mode)} for “${actionLabel(action.sentence)}”. The person decides in Settings › Lead.` }
  }

  async decline(input: ConsentPolicyDecline): Promise<ConsentPolicyView> {
    const project = await requireProject(input.project)
    await this.#store.decline(project, input.plugin, input.action)
    return this.view(project)
  }

  #find(plugin: string, action: string): InstalledStep | undefined {
    const instance = this.#plugins().find((candidate) => candidate.identity.id === plugin)
    const declared = instance?.actions?.find((candidate) => candidate.id === action)
    return instance && declared ? { plugin: instance, action: declared } : undefined
  }
}

const modeWord = (mode: ConsentMode): string => CONSENT_MODE_TITLES[mode]
