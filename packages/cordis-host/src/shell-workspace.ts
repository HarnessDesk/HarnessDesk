import { AsyncLocalStorage } from 'node:async_hooks'

/** The host-supplied checkout of a tool or context invocation, never a tool argument. */
const workspace = new AsyncLocalStorage<string | undefined>()

export const inShellWorkspace = <T>(root: string | undefined, body: () => T): T =>
  workspace.run(root, body)

export const currentShellWorkspace = (): string | undefined => workspace.getStore()

/**
 * The signal of the job a call runs in, when it runs in one: a job's Stop, or
 * its own end, ends the programs it started rather than leaving them to their
 * timeout.
 */
const job = new AsyncLocalStorage<AbortSignal | undefined>()

export const inJobSignal = <T>(signal: AbortSignal | undefined, body: () => T): T =>
  signal ? job.run(signal, body) : body()

export const currentJobSignal = (): AbortSignal | undefined => job.getStore()

/** A job's own folder: the host's record of the job, never an argument (`files.ts`). */
export interface JobFolder {
  readonly path: string
  /** The registration of the plugin whose job it is. Code of another plugin that the job calls into does not reach it. */
  readonly owner: object
  /** False once the job has ended, for whatever of it is still running. */
  readonly running: () => boolean
}

const jobFolder = new AsyncLocalStorage<JobFolder | undefined>()

export const inJobFolder = <T>(folder: JobFolder | undefined, body: () => T): T => jobFolder.run(folder, body)

export const currentJobFolder = (): JobFolder | undefined => jobFolder.getStore()
