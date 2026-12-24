import type { ClientTier } from './client-surface.js'
import type { RuntimeId } from './ids.js'
import type { WorkspaceFolderBinding } from './wire.js'

/**
 * An assistant on this computer that the person lets use the desk.
 *
 * An assistant is a program that serves an MCP client: it says a name and
 * asks. The person answers once, on the page the desk shows, and the answer is
 * kept here, in the desk's own words. The name is what the program calls
 * itself, so this is the person's consent and not a lock: another program the
 * same user runs can say the same name (`docs/decisions.md`).
 */

/** What an assistant may be allowed: Read, Start work and Change settings, in the words the person sees. */
export const ASSISTANT_PERMISSIONS = ['look', 'start', 'settings'] as const
export type AssistantPermission = typeof ASSISTANT_PERMISSIONS[number]
export type AssistantMay = Readonly<Record<AssistantPermission, boolean>>

/** What each permission is called and covers: the same words on the page, in Settings, and in a terminal where there is no window. */
export const ASSISTANT_PERMISSION_WORDS: Readonly<Record<AssistantPermission, { readonly label: string; readonly covers: string }>> = {
  look: { label: 'Read', covers: 'Agents, projects, plugins, tasks, results and code changes, but not your own chats. What it reads goes to that assistant’s provider.' },
  start: { label: 'Start work', covers: 'Tasks, saved Flows and plugin tools, in the projects you have open. This can use your agents’ plans.' },
  settings: { label: 'Change settings', covers: 'Models, options, and plugins on or off. It can also bring up the sign-in and install pages for you.' },
}
/** Said before a person allows anything: what no permission gives. */
export const ASSISTANT_NEVER = 'It can’t answer an agent’s requests, give an agent more access, add a project, merge or install.'

/** The tier of the client door each permission opens. `answer` is no assistant's: only the person answers an agent. */
export const ASSISTANT_TIERS: Readonly<Record<AssistantPermission, ClientTier>> = { look: 'read', start: 'run', settings: 'settings' }

export interface Assistant extends AssistantMay {
  readonly id: string
  /** What the program calls itself. Stated, never proof. */
  readonly name: string
  /** Where it may be used from. Only this computer today. */
  readonly where: 'this-computer'
  /** The HarnessDesk account it was allowed through. None is needed on this computer. */
  readonly account: null
  /** What the person has been asked about and answered, so the same thing is not asked twice. */
  readonly asked: readonly AssistantPermission[]
  readonly decidedAt: number
  readonly lastUsedAt: number | null
}

/** One assistant waiting for the person's answer. */
export interface AssistantAsk {
  readonly id: string
  readonly name: string
  /** What the call that asked needs. */
  readonly needs: readonly AssistantPermission[]
  /** What it is already allowed, or `null` when it has never been allowed. */
  readonly may: AssistantMay | null
  readonly askedAt: number
}

/**
 * A page of its own the window opens because an assistant asked for it. The
 * person does the rest there: a password, a code or a key is typed into
 * HarnessDesk or the agent's own page, never through the assistant.
 */
export type AssistantPage = { readonly id: string } & AssistantPageRequest

export type AssistantPageRequest =
  | { readonly page: 'signIn'; readonly runtime: RuntimeId }
  /** The source is filled in and nothing more: the page reads it, over the network or from a folder, once the person goes on. */
  | { readonly page: 'installPlugin'; readonly source: string }
  /** A folder to add as a project: the one that stood there when the assistant asked, so another put in its place is not what the person adds. */
  | { readonly page: 'addProject'; readonly folder: WorkspaceFolderBinding }

export interface AssistantsState {
  readonly assistants: readonly Assistant[]
  /** The oldest first; the page shows one at a time. */
  readonly asking: readonly AssistantAsk[]
  /** The page to open next, until a window says it has. A folder is a question, so it stays until it is answered. */
  readonly page: AssistantPage | null
  /** A scripted desk lets every assistant do everything, through `HARNESSDESK_ASSISTANTS=1` in its environment. */
  readonly everyone: boolean
}

/** On an assistant's hello: what it will need, and how long the call can wait for the person. Without it, nobody is asked. */
export interface AssistantHelloAsk {
  readonly needs: readonly AssistantPermission[]
  readonly waitMs: number
}

/** The longest a call waits for the person. Assistants cut a tool call off at about a minute. */
export const ASSISTANT_WAIT_MAX_MS = 40_000

export const ASSISTANT_UNNAMED = 'an unnamed program'

/**
 * A stated name as one plain line: no control, formatting or line-breaking
 * characters, which could hide text or reorder the sentence it is shown in,
 * and at most 64 characters.
 */
export const assistantName = (stated: string): string => {
  const clean = stated.normalize('NFC').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/gu, ' ').trim()
  return Array.from(clean).slice(0, 64).join('').trim() || ASSISTANT_UNNAMED
}
