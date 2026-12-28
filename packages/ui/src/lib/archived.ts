import type { RuntimeId, SessionId } from '@harnessdesk/protocol'

/** A conversation an archive's notice is about. */
export interface Archived { readonly runtime: RuntimeId; readonly id: SessionId; readonly label?: string | undefined }

export const countOf = (count: number): string => `${count} ${count === 1 ? 'worktree' : 'worktrees'}`

/** Packages are taken without a question, so whoever takes them says so. */
export const wentWithPackages = (count: number): string =>
  `${countOf(count)} ${count === 1 ? 'was removed with its' : 'were removed with their'} packages and build output.`

/** What an agent answered, as a sentence that can follow another. */
export const asSentence = (text: string): string => {
  const said = text.trim()
  return said && `${said[0]!.toUpperCase()}${said.slice(1)}${/[.!?…]$/.test(said) ? '' : '.'}`
}

/** Three by name, the rest by number. Empty when none has a name. */
export const namesOfArchived = (rows: readonly Archived[]): string => {
  const names = rows.flatMap(row => row.label ? [`"${row.label}"`] : [])
  const said = names.length > 3 || names.length < rows.length && names.length ? [...names.slice(0, 3), `${rows.length - Math.min(3, names.length)} more`] : names
  return said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said.at(-1)}` : said[0] ?? ''
}
