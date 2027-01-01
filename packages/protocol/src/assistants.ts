import type { ClientTier } from './client-surface.js'
import type { RuntimeId } from './ids.js'
import type { WorkspaceFolderBinding } from './wire.js'

/**
 * An assistant that the person lets use the desk.
 *
 * On this computer it is a program that serves an MCP client: it says a name
 * and asks. The person answers once, on the page the desk shows, and the
 * answer is kept here, in the desk's own words. The name is what the program
 * calls itself, so this is the person's consent and not a lock: another
 * program the same user runs can say the same name (`docs/decisions.md`).
 *
 * One connected through the person's account is a paired device
 * (`docs/device-kinds.md`). It is asked about, listed and changed in the same
 * places and by the same words, and it may do less.
 */

/** What an assistant may be allowed: Read, Start work and Change settings, in the words the person sees. */
export const ASSISTANT_PERMISSIONS = ['look', 'start', 'settings'] as const
export type AssistantPermission = typeof ASSISTANT_PERMISSIONS[number]
export type AssistantMay = Readonly<Record<AssistantPermission, boolean>>

/** What each permission is called and covers: the same words on the page, in Settings, and in a terminal where there is no window. */
export const ASSISTANT_PERMISSION_WORDS: Readonly<Record<AssistantPermission, { readonly label: string; readonly covers: string }>> = {
  look: { label: 'Read', covers: 'Agents, projects, plugins, tasks, results and code changes, but not your own chats. It can also bring up one of your projects, or ask you to add one. What it reads goes to that assistant’s provider.' },
  start: { label: 'Start work', covers: 'Tasks, saved Flows and plugin tools, in the projects you have open. This can use your agents’ plans.' },
  settings: { label: 'Change settings', covers: 'Models, options, and plugins on or off. It can also bring up the sign-in and install pages for you.' },
}
/** Said before a person allows anything: what no permission gives. */
export const ASSISTANT_NEVER = 'It can’t answer an agent’s requests, give an agent more access, add a project, merge or install.'

/** Where an assistant is used from: a program on this computer, or a service that reaches it through the person's account. */
export type AssistantWhere = 'this-computer' | 'account'

/** What the person is told of each place, the same on the page, in Settings and in a terminal. */
export const ASSISTANT_PLACES: Readonly<Record<AssistantWhere, {
  readonly where: string
  /** What passes, and who can read it on the way. Nothing passes anywhere on this computer. */
  readonly reads: string | null
  /** What can be allowed there at all. */
  readonly permissions: readonly AssistantPermission[]
  readonly words: Readonly<Record<AssistantPermission, { readonly label: string; readonly covers: string }>>
  readonly never: string
}>> = {
  'this-computer': { where: 'Only on this computer. No account needed.', reads: null, permissions: ASSISTANT_PERMISSIONS, words: ASSISTANT_PERMISSION_WORDS, never: ASSISTANT_NEVER },
  account: {
    where: 'From anywhere, through your HarnessDesk account.',
    reads: 'Unlike your phone, an assistant is not end-to-end encrypted. HarnessDesk’s service and the assistant’s company can read what passes: the names of your projects and Flows, each Team’s goal, and the state of each Run. HarnessDesk keeps none of it and writes none of it to a log. What the assistant’s company keeps is up to that company. Your conversations, code, commands, check output and file paths are never sent.',
    permissions: ['look', 'start'],
    words: {
      look: { label: ASSISTANT_PERMISSION_WORDS.look.label, covers: 'The names of your projects and Flows, each Team’s goal and the state of each Run.' },
      start: { label: ASSISTANT_PERMISSION_WORDS.start.label, covers: 'Saved Flows, in the projects you have open. This can use your agents’ plans.' },
      settings: { label: ASSISTANT_PERMISSION_WORDS.settings.label, covers: 'Only an assistant on this computer can.' },
    },
    never: 'It can’t answer an agent’s requests, change a setting, stop a Run, add a project, merge or install.',
  },
}

/** The tier of the client door each permission opens. `answer` is no assistant's: only the person answers an agent. */
export const ASSISTANT_TIERS: Readonly<Record<AssistantPermission, ClientTier>> = { look: 'read', start: 'run', settings: 'settings' }

export interface Assistant extends AssistantMay {
  readonly id: string
  /** What the program calls itself. Stated, never proof. */
  readonly name: string
  readonly where: AssistantWhere
  /**
   * Always `null`: none is needed on this computer, and one connected through an account came through the one signed in
   * here. Signing out removes it, so there is never another account to name.
   */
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
  readonly where: AssistantWhere
  /** What the call that asked needs. Connecting through the account asks to read, and the person adds the rest. */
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
  | { readonly page: 'addProject'; readonly folder: WorkspaceFolderBinding; /** The assistant opened HarnessDesk on it, so the window goes there once it is added. */ readonly show?: true }
  /** A project that is open here, by the path the person opened it by: the window goes to it. */
  | { readonly page: 'project'; readonly path: string }

export interface AssistantsState {
  readonly assistants: readonly Assistant[]
  /** The oldest first; the page shows one at a time. */
  readonly asking: readonly AssistantAsk[]
  /** The page to open next, until a window says it has. A folder is a question, so it stays until it is answered. */
  readonly page: AssistantPage | null
  /** A scripted desk lets every assistant on this computer do everything, through `HARNESSDESK_ASSISTANTS=1` in its environment. */
  readonly everyone: boolean
}

/** On an assistant's hello: what it will need, and how long the call can wait for the person. Without it, nobody is asked. */
export interface AssistantHelloAsk {
  readonly needs: readonly AssistantPermission[]
  readonly waitMs: number
}

/**
 * The longest one greeting waits for the person. Assistants cut a tool call off at about a minute; one whose client lets
 * a call run longer greets again while the page is up (`packages/cli/src/mcp.ts`).
 */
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
