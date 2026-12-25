import { CONSENT_MODES, shortestUniquePathLabels, type ConsentMode, type PluginGrantChange, type PluginReviewStep, type PluginReviewStepChoice } from '@harnessdesk/protocol'

/**
 * How a plugin's steps will start, as the review of an install or an update says it: from the mode the host will hold
 * each to, the person's own kept choices counted in, never from the default the plugin names.
 */

/**
 * The groups a review lists steps under, by the loosest mode one has in any project here: a step that starts by itself
 * anywhere is never under the ones that wait. An Act is said as "may": a limit, a hook or another plugin that calls the
 * step still has the host ask.
 */
export const STEP_GROUPS: readonly { readonly mode: ConsentMode; readonly title: string }[] = [
  { mode: 'ask', title: 'Steps that wait for you' },
  { mode: 'act', title: 'Steps that may start without asking you' },
  { mode: 'observe', title: 'Steps the plugin is asked to try as a dry run' },
  { mode: 'off', title: 'Steps that are off' },
]

export const loosestMode = (step: PluginReviewStep): ConsentMode =>
  [step.mode, ...step.chosen.map(choice => choice.mode)].reduce((a, b) => CONSENT_MODES.indexOf(b) > CONSENT_MODES.indexOf(a) ? b : a)

/** How the review names each project the person chose something in: by its folder, with as much of its path as tells it from another of that name, the open one included. */
export type ProjectNames = (project: string) => string
export const projectNames = (steps: readonly PluginReviewStep[], open: string | null): ProjectNames => {
  const plain = (project: string): string => project.replaceAll('\\', '/')
  const labels = shortestUniquePathLabels([...(open === null ? [] : [open]), ...steps.flatMap(step => step.chosen.map(choice => choice.project))].map(plain))
  return project => labels.get(plain(project)) ?? project
}

/** Projects as a sentence names them, the open one first: two by name, the rest by how many. */
const places = (projects: readonly string[], open: string | null, name: ProjectNames): string => {
  const names = [...projects].sort((a, b) => Number(b === open) - Number(a === open)).map(name)
  return names.length > 2 ? `${names[0]}, ${names[1]} and ${names.length - 2} more` : names.join(' and ')
}

const choiceLine = (choice: PluginReviewStepChoice, where: string): string =>
  // "Again" is for a yes that ends here. A dry run no longer offered never asked, and neither did a yes that ended before.
  choice.lapsed ? `Asks you${choice.lapsed === 'act' && choice.was !== 'ask' ? ' again' : ''} in ${where}`
    : choice.mode === 'act' ? `May go ahead without asking in ${where}, as you chose before${choice.unsure ? ', unless it changed since' : ''}`
      : choice.mode === 'observe' ? `A dry run in ${where}, as you chose before`
        : choice.mode === 'off' ? `Off in ${where}, as you chose before`
          : `Asks you in ${where}, as you chose before`

const ELSEWHERE: Readonly<Record<ConsentMode, string>> = {
  ask: 'Waits for you in other projects', act: 'May go ahead without asking in other projects', observe: 'A dry run in other projects', off: 'Off in other projects',
}
const NOW: Readonly<Record<ConsentMode, string>> = {
  ask: 'It now waits for you', act: 'It may now go ahead without asking', observe: 'It now starts as a dry run', off: 'It is now off',
}

/** What the step's group does not say: a default this update changes, and the projects where the person's choice decides. */
export const stepLines = (step: PluginReviewStep, open: string | null, name: ProjectNames, change?: PluginGrantChange['step']): string[] => {
  const lines: string[] = []
  // A step nobody chose for is asked about whatever its default, once a table of choices could not be read: no default changes then.
  if (change?.was !== undefined && change.was !== change.now && step.mode === change.now) lines.push(NOW[step.mode])
  const said = new Map<string, { readonly choice: PluginReviewStepChoice; readonly projects: string[] }>()
  for (const choice of step.chosen) {
    const key = choiceLine(choice, '')
    const held = said.get(key)
    if (held) held.projects.push(choice.project)
    else said.set(key, { choice, projects: [choice.project] })
  }
  for (const { choice, projects } of said.values()) lines.push(choiceLine(choice, places(projects, open, name)))
  if (loosestMode(step) !== step.mode) lines.push(ELSEWHERE[step.mode])
  return lines
}

/** Whether how a step really starts changes with this update, in any project, though the plugin declares it as before. */
export const startsOtherwise = (step: PluginReviewStep): boolean =>
  step.chosen.some(choice => choice.was !== undefined && choice.was !== choice.mode)

/** Whether it may change: a yes in force now, that this version may end. */
export const mayStartOtherwise = (step: PluginReviewStep): boolean =>
  startsOtherwise(step) || step.chosen.some(choice => choice.was === 'act' && choice.unsure)
