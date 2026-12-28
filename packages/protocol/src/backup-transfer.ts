import type { BackupReport, HostParams, HostResult } from './wire.js'

/** Even with six bytes of JSON escaping per code unit, a chunk fits on the wire. */
export const BACKUP_CHUNK_CHARS = 4 * 1024 * 1024

/** At most three UTF-8 bytes per code unit, with room left for the request envelope. */
const INLINE_BACKUP_CHARS = 32 * 1024 * 1024

type BackupRequest = <M extends 'backup/import' | 'backup/importChunk'>(
  method: M, params: HostParams<M>,
) => Promise<HostResult<M>>

/** Wait for each piece to be accepted before sending the next. */
export const sendBackupImport = async (request: BackupRequest, backup: unknown): Promise<BackupReport> => {
  const text = JSON.stringify(backup)
  if (text === undefined || text.length <= INLINE_BACKUP_CHARS) return request('backup/import', { backup })

  const upload = globalThis.crypto.randomUUID()
  for (let offset = 0; offset < text.length; offset += BACKUP_CHUNK_CHARS) {
    const result = await request('backup/importChunk', {
      upload, offset, length: text.length, text: text.slice(offset, offset + BACKUP_CHUNK_CHARS),
    })
    if (result) return result
  }
  throw new Error('The backup restore did not finish. Choose the backup file again.')
}
