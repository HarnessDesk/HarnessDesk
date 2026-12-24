import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, parse } from 'node:path'

import {
  CLI_ONLY_METHODS, PRIVATE_CLIENT_METHODS,
  type AssistantPageRequest, type ClientMethodName, type HostParams, type RuntimeId,
} from '@harnessdesk/protocol'

import { isWithinPath } from './path-confinement.js'

/**
 * What an allowed assistant may point a request at.
 *
 * A permission says what an assistant may do. This says where: in the
 * projects open on this desk, and with the conversations that are a task's or
 * a Team's. The person's own chats are not among them, and neither is any
 * other folder on the computer. The command line is the person's own and is
 * not held to this.
 */

/** Every method an assistant can reach. One added to the client surface has to be placed in `REACH` before this compiles. */
export type AssistantMethod = Exclude<ClientMethodName, keyof typeof PRIVATE_CLIENT_METHODS | keyof typeof CLI_ONLY_METHODS>

/** The desk's side: read for every request, so a project closed or a Team ended counts at once. */
export interface AssistantGround {
  /** The open projects as real paths, and never the desk's own chat folders. */
  readonly projects: () => readonly string[]
  /** The agents this conversation id is a task's or a Team's with. None when it is the person's own, or nobody's. */
  readonly workWith: (session: string) => readonly string[]
  /** The conversation a Seat holds, when it is a Team's. */
  readonly isTeamSeat: (seat: string) => boolean
  /** Where a task works: its folder, and the project it was started in when that is another. None when there is no such task. */
  readonly taskFolders: (run: string) => readonly string[]
  /** Brings up one of the app's own pages for the person. */
  readonly show: (page: AssistantPageRequest) => void
  /** Where the person answers it: in HarnessDesk, or with a command where there is no window. */
  readonly answersIn: () => string
}

const refusal = (wireCode: string, message: string): Error => Object.assign(new Error(message), { wireCode })
const notOpen = (): Error => refusal('folderNotOpen',
  'That folder is not in a project open in HarnessDesk. projects lists the ones that are. Call open with the folder to ask the person to add it.')
const notWork = (): Error => refusal('refused',
  'That conversation is the person’s own. An assistant reads only the conversations of tasks and Teams.')

const realFolder = async (path: string): Promise<string | null> => isAbsolute(path) ? await realpath(path).catch(() => null) : null

/** The nearest open project that holds this folder. Both are real paths, so a link that leads out of a project is out of it. */
export const projectHolding = (folder: string, projects: readonly string[]): string | null =>
  projects.filter(project => isWithinPath(project, folder)).sort((a, b) => b.length - a.length)[0] ?? null

async function held(ground: AssistantGround, path: string): Promise<{ readonly folder: string; readonly project: string }> {
  const folder = await realFolder(path)
  const project = folder && projectHolding(folder, ground.projects())
  if (!folder || !project) throw notOpen()
  return { folder, project }
}

type Reach = {
  readonly [M in AssistantMethod]: 'desk' | ((ground: AssistantGround, params: HostParams<M>) => Promise<HostParams<M>>)
}

/** `root` names a project: a folder inside one is that project. */
const inProject = async <P extends { readonly root: string }>(ground: AssistantGround, params: P): Promise<P> =>
  ({ ...params, root: (await held(ground, params.root)).project })
/** `cwd` names the folder to work in, or none. What goes on is its real path, so a link moved afterwards leads nowhere else. */
const inFolder = async <P extends { readonly cwd?: string }>(ground: AssistantGround, params: P): Promise<P> =>
  params.cwd === undefined ? params : { ...params, cwd: (await held(ground, params.cwd)).folder }

/**
 * `desk`: it names no folder to read or work in, and no conversation. One that
 * narrows a list to a project only compares the path, and opens nothing.
 */
const REACH: Reach = {
  'client/hello': 'desk', 'client/subscribe': 'desk',
  'client/agents': 'desk', 'client/agent': 'desk', 'client/agent/set': 'desk', 'client/agent/signIn': 'desk',
  'client/projects': 'desk', 'client/plugins': 'desk', 'client/plugin': 'desk', 'client/plugin/set': 'desk', 'client/plugin/install': 'desk',
  'client/plugin/use': async (ground, params) =>
    params.project === undefined ? params : { ...params, project: (await held(ground, params.project)).project },
  'plugin/api': 'desk', 'plugin/describe': 'desk',

  'brief/start': async (ground, params) => {
    if (params.continue !== undefined) {
      const folders = await Promise.all(ground.taskFolders(params.continue).map(realFolder))
      // A task that is not there is said by the start itself.
      if (folders.length > 0 && !folders.some(folder => folder && projectHolding(folder, ground.projects()))) throw notOpen()
    }
    return inFolder(ground, params)
  },
  'brief/list': 'desk', 'brief/read': 'desk', 'brief/changes': 'desk', 'brief/stop': 'desk',

  'goal/list': 'desk', 'goal/read': 'desk', 'team/intent': 'desk', 'team/card-result': 'desk',
  'flow/catalog': inProject, 'flow/source': inProject, 'flow/preview': inProject,
  'flow/start-goal': async (ground, params) => {
    // The window's own receipt for a folder it has open. An assistant has none to give.
    if (params.expectedFolder !== undefined) throw notOpen()
    return inProject(ground, params)
  },
  'flow/execution': 'desk', 'flow/execution/stop': 'desk', 'flow/executions': 'desk',
  'finding/run': 'desk', 'finding/list': 'desk', 'evidence/board': 'desk', 'insight/goal': 'desk',

  'session/loadout': async (ground, params) => {
    const agents = ground.workWith(params.session).filter(one => params.runtime === undefined || one === params.runtime)
    if (agents.length === 0) throw notWork()
    // Named here when it is the only one, so the same id in the person's own chat with another agent is not the one read.
    return agents.length === 1 ? { ...params, runtime: agents[0]! as RuntimeId } : params
  },
  'evidence/seat': async (ground, params) => {
    if (!ground.workWith(params.sessionId).includes(params.runtime)) throw notWork()
    return params
  },
  'attachment/seat': async (ground, params) => {
    if (!ground.isTeamSeat(params.seat)) throw notWork()
    return params
  },

  'library/read': inFolder, 'library/definition': inFolder, 'library/usage': 'desk',

  // Which folders are projects is the person's to say, since every other limit here stands on it.
  'workspace/open': async (ground, params) => {
    const folder = await realFolder(params.path)
    if (!folder) throw refusal('folderNotOpen', 'There is no such folder on this computer. Give its full path.')
    const project = projectHolding(folder, ground.projects())
    if (project) return { path: project }
    if (folder === parse(folder).root || folder === await realpath(homedir())) {
      throw refusal('folderNotOpen', 'The home folder and the whole disk cannot be a project. Choose a folder inside.')
    }
    ground.show({ page: 'addProject', path: folder })
    throw refusal('folderNotOpen', `HarnessDesk is asking the person whether to add this folder as a project. Ask them to answer ${ground.answersIn()}, then call open again.`)
  },
}

/** The request as an assistant may make it, with its folders as real paths; or a refusal, with nothing read. */
export async function holdAssistant<M extends ClientMethodName>(ground: AssistantGround, method: M, params: HostParams<M>): Promise<HostParams<M>> {
  const reach = (REACH as Readonly<Record<string, Reach[AssistantMethod] | undefined>>)[method]
  if (reach === undefined) throw refusal('notOnClientSurface', 'This method is not one an assistant may call.')
  return reach === 'desk' ? params : await (reach as (ground: AssistantGround, params: HostParams<M>) => Promise<HostParams<M>>)(ground, params)
}

/** Whether a notice an agent left for the person is a task's or a Team's. One from the person's own chat is theirs. */
export const noticeIsWork = (ground: AssistantGround, from: { readonly runtime: string; readonly sessionId: string }): boolean =>
  ground.workWith(from.sessionId).includes(from.runtime)
