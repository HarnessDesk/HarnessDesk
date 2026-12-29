/**
 * A manager session: one conversation with a signed-in agent that can talk and call the tools it was handed, and
 * nothing else. It runs no command, reads and writes no file, reaches no website, and has none of the person's own
 * tool servers, plugins, skills or hooks.
 *
 * It is how the desk's manager runs on an agent the person already signed in to, without a key. The desk owns what
 * the tools do and whether each call is allowed; the adapter owns that nothing outside those tools can happen, and
 * says so by ending the session when something does (`breach`).
 */
export interface ManagerTool {
  readonly name: string
  readonly description: string
  /** JSON Schema of the arguments. */
  readonly inputSchema: unknown
}

export interface ManagerCall {
  /** The agent's own id for the call, unique within the session. */
  readonly id: string
  readonly tool: string
  readonly input: unknown
}

export interface ManagerCallResult {
  readonly ok: boolean
  readonly text: string
}

/** Tokens the agent reported for this session so far, counted by the agent itself; zeros until it reports any. */
export interface ManagerUsage {
  /** Input read fresh: what a cache served is counted apart. */
  readonly inputTokens: number
  readonly cachedInputTokens: number
  readonly outputTokens: number
}

export interface ManagerSessionOptions {
  /** Who the agent is here and how it must answer. Its standing instructions for the whole session. */
  readonly instructions: string
  readonly tools: readonly ManagerTool[]
  /** An empty folder the desk owns: no project's files or instructions may sit there. */
  readonly cwd: string
  /** The model to use, by the agent's own id; absent is the agent's own choice. */
  readonly model?: string | null
  /** How hard it should think, by the id its model lists. An agent that takes no such word leaves it out. */
  readonly effort?: string | null
  /**
   * The session has to be on the account the agent's conversations use now. An adapter that can compare the two does so
   * before the session opens, and refuses another as `not-held`, with `what` set to `account`.
   */
  readonly sameAccount?: boolean
  /**
   * Runs one of `tools`. May take as long as the desk needs; the agent waits. The signal ends with the turn, and an
   * answer after that is dropped.
   */
  readonly call: (call: ManagerCall, signal: AbortSignal) => Promise<ManagerCallResult>
  /**
   * Whether the agent may be asked anything now. An adapter that has to wait for its agent between `turn` and sending the
   * words asks this last; on a no it sends nothing and ends the session as `stopped`, with `what` set to `away`.
   */
  readonly mayBegin?: () => Promise<boolean>
  /** Told whenever the agent does anything at all, so a caller can tell thinking from hanging. */
  readonly onActivity?: () => void
}

export interface ManagerTurn {
  /** The agent's answer: its closing words, without what it said on the way. */
  readonly text: string
}

export interface ManagerSession {
  /** The model the agent says it is using. */
  readonly model: string | null
  /** Set once the session can take no further turn; a new one has to be opened. */
  readonly ended: ManagerError | null
  usage(): ManagerUsage
  /** One turn. Rejects with a `ManagerError`, always. Aborting stops the agent and ends the session. */
  turn(text: string, signal: AbortSignal): Promise<ManagerTurn>
  /** Ends the session and its process. Safe to call more than once. */
  close(): Promise<void>
}

/**
 * Why a manager session failed.
 *
 * - `limit`: the account's allowance is used up. Another agent, or waiting for the reset, is what helps.
 * - `signed-out`: the agent is not signed in.
 * - `busy`: the service was unreachable or shedding load. The same request may pass in a moment.
 * - `too-long`: the conversation no longer fits the model.
 * - `breach`: the agent did, or tried to do, something outside its tools. `what` names it. Never retried.
 * - `not-held`: the agent did not confirm the limits this session needs, so nothing was sent to it.
 * - `stopped`: the caller aborted.
 * - `failed`: anything else.
 */
export type ManagerFailure = 'limit' | 'signed-out' | 'busy' | 'too-long' | 'breach' | 'not-held' | 'stopped' | 'failed'

export class ManagerError extends Error {
  constructor(readonly failure: ManagerFailure, message: string, readonly what: string | null = null) {
    super(message)
    this.name = 'ManagerError'
  }
}

/** How a runtime holds a manager session, declared only by an adapter that implements `AgentRuntime.openManager`. */
export interface ManagerControl {
  /** How the limits are held, for the person to read. */
  readonly how: string
}

/** A key, by how its variable is named. A sign-in an agent keeps in the environment (an OAuth token) is not one. */
const KEY_NAME = /API_?KEY|ACCESS_KEY|SECRET|PASSWORD|CREDENTIAL|(?<!OAUTH)_TOKEN/i
/** Variables without any that names a key, or that starts as one of `vendor` does, except those in `keep`. For what the desk itself hands a process that manages. */
export const withoutKeys = <V extends string | undefined>(env: Readonly<Record<string, V>>, vendor: readonly string[] = [], keep: readonly string[] = []): Record<string, V> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => keep.includes(name) || !KEY_NAME.test(name) && !vendor.some(prefix => name.startsWith(prefix))))

/** What any program needs to start here, reach the network and find the system's own sign-in store. Windows spells some in mixed case. */
const MACHINE: ReadonlySet<string> = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'LC_COLLATE', 'LC_NUMERIC', 'LC_TIME', 'LC_MONETARY',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR', 'XDG_CONFIG_DIRS', 'XDG_DATA_DIRS', 'TZ', 'TERM', 'NO_COLOR', 'TMPDIR', 'TMP', 'TEMP', '__CF_USER_TEXT_ENCODING',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'ALLUSERSPROFILE', 'PUBLIC', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'])
/**
 * What an agent that manages is started with: the machine's own variables and those in `keep`, which say where its
 * sign-in is. Nothing else, known or not, so an agent chosen for its sign-in runs on that sign-in or not at all, and no
 * key, provider switch or setting of the person's shell can come with it under a name nobody thought of.
 */
export const managerEnvironment = <V extends string | undefined>(env: Readonly<Record<string, V>>, keep: readonly string[] = []): Record<string, V> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => keep.includes(name) || MACHINE.has(name.toUpperCase())))
