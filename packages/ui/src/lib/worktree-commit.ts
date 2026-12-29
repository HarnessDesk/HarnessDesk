import type { WorktreeCommit } from '@harnessdesk/protocol'

const placeOf = ({ on, tag }: WorktreeCommit): string => `${tag ? 'the tag ' : ''}${on}`

/** Where the work of one worktree stays, for the question before it goes. `commit`: it is on no branch. */
export const staysOn = (commit: WorktreeCommit): string => `Its commit ${commit.id} stays on ${placeOf(commit)}.`

/** The same for several: three places by name, the rest by number. */
export const stayOn = (commits: readonly (WorktreeCommit | undefined)[]): string => {
  const loose = commits.filter(commit => commit !== undefined), one = loose.length === 1
  if (!loose.length) return 'Their branches are kept.'
  const all = [...new Set(loose.map(placeOf))], names = all.length > 3 ? [...all.slice(0, 3), `${all.length - 3} more`] : all
  const places = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
  return `${loose.length === commits.length ? 'They are' : `Branches are kept. ${one ? 'One is' : `${loose.length} are`}`} on no branch, and ${one ? 'its commit stays' : 'their commits stay'} on ${places}.`
}
