import { wireCodeOf, type AssistantPageRequest, type HostParams, type HostResult } from '@harnessdesk/protocol'

import { cannotBeProject, projectHolding, realFolder } from './assistant-door.js'
import { clientProjects } from './client-agents.js'
import type { HostContext } from './methods/context.js'
import { savedWorkspaceBinding, savedWorkspaceFolder } from './state.js'

type Shown = HostResult<'client/project/show'>

/**
 * All an assistant is told of a folder that is in no open project, apart from
 * the question being asked: the same words whether it is missing, is the home
 * folder, or is one the person has already answered about.
 */
const NOT_OPEN = 'This folder is not a project open in HarnessDesk. If the person wants to work in it there, call open with it, which asks them to add it.'

/**
 * Brings HarnessDesk to the project the caller works in, as `connect` does with
 * a folder. A project that is open is shown. Any other folder is the question
 * `open` brings up, and stays the person's to answer. `connect` starts every
 * session, so it asks about a folder once: `open`, which passes on the person's
 * own request, asks each time.
 */
export async function showClientProject(ctx: HostContext, { folder: named }: HostParams<'client/project/show'>): Promise<Shown> {
  const { assistants, assistant } = ctx
  const folder = await realFolder(named)
  const projects = clientProjects(ctx).map(({ path, name }) => {
    const saved = ctx.state.state.workspaces.find(one => one.path === path)
    return { path, name, at: (saved && savedWorkspaceFolder(saved)) ?? path, kept: !!saved && !!savedWorkspaceBinding(saved) }
  })
  const at = folder && projectHolding(folder, projects.map(one => one.at))
  const project = projects.find(one => one.at === at)
  /** Puts the page up, or says what stands in its way. */
  const show = (page: AssistantPageRequest): string | undefined => {
    // Finding the folder takes a moment, in which the person can take Read away.
    assistant?.stillAllowed()
    try { assistants.show(page) }
    catch (error) {
      if (error instanceof Error && ['assistantsBusy', 'assistantNoWindow'].includes(wireCodeOf(error) ?? '')) return error.message
      throw error
    }
  }
  if (project) {
    // One from before HarnessDesk kept which folder it opened is opened again by the person, not by a caller.
    const note = project.kept ? show({ page: 'project', path: project.path }) : 'The person has to open this project in HarnessDesk themselves.'
    return { project: { path: project.path, name: project.name }, ...(note ? { note } : {}) }
  }
  if (!assistant) return { project: null, note: 'This folder is not a project on this desk. Add it with harnessdesk open.' }
  // Held to the folder that stands there now, which is the only one an answer adds.
  const asked = folder && !await cannotBeProject(folder) ? await ctx.workspaces.readFolder(folder).catch(() => null) : null
  // Said of any folder alike. While one question is up nothing else comes up, and an assistant could name folders unseen to learn which are there.
  const busy = assistants.askingAbout(asked)
  if (busy) return { project: null, note: busy }
  if (!asked || assistants.answered(asked)) return { project: null, note: NOT_OPEN }
  return { project: null, note: show({ page: 'addProject', folder: asked, show: true })
    ?? `HarnessDesk is asking the person whether to add this folder as a project. Ask them to answer ${assistants.answersIn}. It goes to the project once they add it.` }
}
