import { sameWorkspaceFolderIdentity } from '@harnessdesk/protocol'

const parts = (identity: string | undefined): RegExpExecArray | null =>
  typeof identity === 'string' ? /^(-?\d+):([1-9]\d*):([1-9]\d*)$/.exec(identity) : null

/**
 * Whether a saved folder is the one read now with only its birth moved back. macOS does that to a folder when an older
 * one is unpacked or copied into it: same device, same inode, an earlier birth. A folder made after the saved one, also
 * one given its inode, is born later, so an earlier birth is never another folder. Elsewhere nothing moves a birth.
 */
export const unpackedInto = (saved: string | undefined, read: string | undefined): boolean => {
  if (process.platform !== 'darwin') return false
  const was = parts(saved), now = parts(read)
  return !!was && !!now && was[1] === now[1] && was[2] === now[2] && BigInt(now[3]!) < BigInt(was[3]!)
}

/** Whether the folder read now is the saved one, for a project, a list of folders and the folder of the Lead. */
export const sameFolderIdentity = (saved: string | undefined, read: string | undefined): boolean =>
  sameWorkspaceFolderIdentity(saved, read) || unpackedInto(saved, read)

/** Whether the folder read now is another than a conversation's. A disk is given another device number when it is mounted again. */
export const otherFolderIdentity = (saved: string, read: string): boolean =>
  saved.split(':').slice(-2).join(':') !== read.split(':').slice(-2).join(':') && !unpackedInto(saved, read)
