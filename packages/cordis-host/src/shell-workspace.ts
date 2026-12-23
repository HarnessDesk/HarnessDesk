import { AsyncLocalStorage } from 'node:async_hooks'

/** The host-supplied checkout of a tool or context invocation, never a tool argument. */
const workspace = new AsyncLocalStorage<string | undefined>()

export const inShellWorkspace = <T>(root: string | undefined, body: () => T): T =>
  workspace.run(root, body)

export const currentShellWorkspace = (): string | undefined => workspace.getStore()

/**
 * The signal of the job a call runs in, when it runs in one: a job's Stop
 * ends the programs it started, rather than leaving them to their timeout.
 */
const job = new AsyncLocalStorage<AbortSignal | undefined>()

export const inJobSignal = <T>(signal: AbortSignal | undefined, body: () => T): T =>
  signal ? job.run(signal, body) : body()

export const currentJobSignal = (): AbortSignal | undefined => job.getStore()

/** The job's own folder, for a call that runs in one: the host's record of the job, never an argument (`files.ts`). */
const jobFolder = new AsyncLocalStorage<string | undefined>()

export const inJobFolder = <T>(folder: string | undefined, body: () => T): T => jobFolder.run(folder, body)

export const currentJobFolder = (): string | undefined => jobFolder.getStore()
