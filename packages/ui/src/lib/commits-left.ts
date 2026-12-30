/** Commits a switch would leave on no branch: how many, and the newest, which is where a branch keeps them all. */
export interface CommitsLeft {
  readonly count: number
  readonly at: string
  /** The yes to leaving exactly these. A host from before it goes by `at`. */
  readonly leave: string
}

/** What the host's refusal over them says; null for any other refusal. */
export const commitsLeft = (error: unknown): CommitsLeft | null => {
  const { code, data } = (error ?? {}) as { code?: unknown; data?: Partial<CommitsLeft> | null }
  return code === 'commitsLeft' && typeof data?.count === 'number' && typeof data.at === 'string' ? { count: data.count, at: data.at, leave: typeof data.leave === 'string' ? data.leave : data.at } : null
}
