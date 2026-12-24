import { capabilityBroker, fsMkdir, fsReadBytes, type FileRange } from './capabilities.js'
import { defineProposal, notNamedSentence, type ProposalScope } from './proposals.js'
import type { RegisteredPlugin } from './runtime.js'

/**
 * The `files` proposal: bytes, folders and a job's own folder.
 *
 * `ctx.fs` reads and writes text in a folder that is already there, inside the
 * checkout. A plugin that names `"files"` can also write bytes and make the
 * folders above a file (`ctx.fs.write(path, bytes, { folders: true })`), read
 * bytes and make a folder (`ctx.files`), and, while a job of its own runs,
 * reach that job's own folder (`job.workDir`) with every one of them.
 *
 * The checkout is still the `workspace` grant's. A job's folder is outside it,
 * so it takes the `storage` grant, and only that job's calls reach it: which
 * folder that is comes from the host's record of the job, never from the
 * plugin, and it is deleted when the job ends.
 */
export const FILES_PROPOSAL = 'files'

/** Refuses the widened `ctx.fs` for a plugin the host did not give the `files` proposal, with the proposal's own sentence. */
export const assertFilesProposal = (owner: Pick<RegisteredPlugin, 'proposedApi'>): void => {
  if (!owner.proposedApi.has(FILES_PROPOSAL)) throw new Error(notNamedSentence(FILES_PROPOSAL))
}

export interface FilesApi {
  /** A file's bytes: the whole file up to 64 MB, or the part `range` names. */
  read(path: string, range?: FileRange): Promise<Uint8Array>
  /** Makes a folder, and any missing above it. One that is already there is fine. */
  mkdir(path: string): Promise<void>
}

declare module './proposals.js' {
  interface ProposedApis {
    /**
     * Bytes and folders: `read` and `mkdir` here, and on `ctx.fs.write` bytes
     * and `{ folders: true }`. Held to the `workspace` permission in the
     * checkout; while a job runs, its own folder too, with the `storage`
     * permission. See `files.ts`.
     */
    readonly files: FilesApi
  }
}

const filesFor = (scope: ProposalScope): FilesApi => Object.freeze({
  async read(path: string, range?: FileRange): Promise<Uint8Array> {
    const broker = capabilityBroker()
    if (!broker) return fsReadBytes(scope.runtime, scope.registered, path, range)
    return new Uint8Array(Buffer.from(await broker.call({ kind: 'fs', method: 'readBytes', path, ...(range ? { range } : {}) }) as string, 'base64'))
  },
  async mkdir(path: string): Promise<void> {
    const broker = capabilityBroker()
    if (!broker) return fsMkdir(scope.runtime, scope.registered, path)
    await broker.call({ kind: 'fs', method: 'mkdir', path })
  },
})

defineProposal(FILES_PROPOSAL, 'Bytes, folders and a job’s own folder: ctx.files, and more on ctx.fs.write.', filesFor)
