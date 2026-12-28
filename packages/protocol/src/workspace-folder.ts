/** Legacy folder identities included the device before the inode and birth time. */
export function workspaceFolderIdentityKey(identity: string | undefined): string | undefined {
  // A missing birth time cannot distinguish inode reuse, so keep the legacy device check.
  return identity?.match(/^-?\d+:([1-9]\d*:[1-9]\d*)$/)?.[1] ?? identity
}

export const sameWorkspaceFolderIdentity = (a: string | undefined, b: string | undefined): boolean =>
  workspaceFolderIdentityKey(a) === workspaceFolderIdentityKey(b)
