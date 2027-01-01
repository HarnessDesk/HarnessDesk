import { basename } from 'node:path'

import { wireCodeOf, type AssistantPageRequest, type HostParams, type HostResult } from '@harnessdesk/protocol'

import { cannotBeProject, projectHolding, realFolder } from './assistant-door.js'
import { isManagedChatFolder } from './chats.js'
import type { HostContext } from './methods/context.js'
import { savedWorkspaceBinding, savedWorkspaceFolder } from './state.js'

type Shown = HostResult<'client/project/show'>

/**
 * All an assistant is told of a folder it may not work in, apart from the
 * question being asked: the same words whether it is missing, is the home
 * folder, or is one the person has already answered about.
 */
const NOT_SHOWN = 'HarnessDesk did not go to this folder: it is not a project you may work in there. If the person wants it to be one, they can add it in HarnessDesk, or you can call open with it, which needs Start work.'

/** One saved before HarnessDesk kept which folder a project is. Said as it stands: it is on the list, and `projects` names it, but nobody can tell a caller that it is still that folder. */
const fromOlder = (name: string): string =>
  `HarnessDesk did not go to ${name}: the project was added by an older version, which did not keep which folder it is. Ask the person to open it in HarnessDesk once. After that you can go there, and the tools of its chats work.`

/** The projects on the desk that the caller may be shown, each with where its folder is. */
const projectsFor = ({ state, assistant }: HostContext) => {
  const reached = assistant && new Set(assistant.projects())
  return state.state.workspaces
    .map(one => ({ path: one.path, name: one.name || basename(one.path), at: savedWorkspaceFolder(one) ?? one.path, one }))
    // The person at a terminal has every project they opened. An assistant has the ones it can work in.
    .filter(({ at, one }) => reached ? reached.has(at) : !one.fromBackup && !isManagedChatFolder(state, one.path))
}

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
  const projects = projectsFor(ctx)
  const at = folder && projectHolding(folder, projects.map(one => one.at))
  const project = projects.find(one => one.at === at)
  /** Puts the page up, or says what stands in its way. */
  const show = (page: AssistantPageRequest): string | undefined => {
    // Finding the folder takes a moment, in which the person can take Read away.
    assistant?.stillAllowed()
    try { assistants.show(page, assistant?.name) }
    catch (error) {
      if (error instanceof Error && ['assistantsBusy', 'assistantNoWindow'].includes(wireCodeOf(error) ?? '')) return error.message
      throw error
    }
  }
  if (project) {
    // One from before HarnessDesk kept which folder it opened is opened again by the person, not by a caller.
    const note = savedWorkspaceBinding(project.one) ? show({ page: 'project', path: project.path }) : fromOlder(project.name)
    return { project: { path: project.path, name: project.name }, ...(note ? { note } : {}) }
  }
  if (!assistant) return { project: null, note: 'This folder is not a project on this desk. Add it with harnessdesk open.' }
  // Held to the folder that stands there now, which is the only one an answer adds.
  const asked = folder && !await cannotBeProject(folder) ? await ctx.workspaces.readFolder(folder).catch(() => null) : null
  const stands = assistants.folderStands(asked)
  // Said of any folder alike. While one question is up nothing else comes up, and an assistant could name folders unseen to learn which are there.
  if (stands === 'busy') return { project: null, note: assistants.busyAsking }
  if (!asked || stands === 'answered') return { project: null, note: NOT_SHOWN }
  return { project: null, note: show({ page: 'addProject', folder: asked, show: true }) ?? assistants.askingToAdd }
}
