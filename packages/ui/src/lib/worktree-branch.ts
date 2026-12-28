/**
 * The branch a worktree's name becomes.
 *
 * The host's own rule (`slugify` in `packages/server/src/worktree.ts`), kept
 * here so a preview cannot promise a branch the host will not make: lower
 * case, dashes, nothing git rejects, namespaced `harnessdesk/` so it is
 * recognisable among a person's own branches and can never collide with one.
 * The dialog that asks for the name and the composer chip that shows it
 * afterwards both read it, and two copies of a rule are two rules.
 *
 * One difference, on purpose: the host gives an empty slug a timestamp, and
 * here an empty slug stays empty, because the dialog asks for a name rather
 * than inventing one.
 */
export const slugify = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .replace(/\.\.+/g, '.')
    .slice(0, 48)

export const worktreeBranch = (name: string): string => `harnessdesk/${slugify(name)}`

export { automaticWorktreeName } from '@harnessdesk/protocol'

/** The words a message starts with, for naming: what the person typed, not the context riding along. */
export const messageText = (input: readonly { readonly type: string; readonly text?: string; readonly deskContext?: unknown }[]): string =>
  input.flatMap((part) => part.type === 'text' && typeof part.text === 'string' && !part.deskContext ? [part.text] : []).join(' ')
