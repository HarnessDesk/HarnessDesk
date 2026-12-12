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

/** How long a name read from a message may grow: a branch and a folder, not a sentence. */
const NAMED_FROM_MESSAGE_MAX = 32

/**
 * The name of the worktree a draft is given without asking (#2346's default
 * "New worktree"), read from the message that starts it: the first few words
 * of `text`, so the folder and the branch say what the work is about
 * (`harnessdesk/add-a-readme`) rather than `harnessdesk/session-0ae04771-…`.
 *
 * Only the name changes. The host still keeps it under `harnessdesk/`, still
 * numbers a second one with the same words (`add-a-readme-2`), and still
 * deletes a session branch only when the session index vouches for it. A
 * message with too few plain letters or digits to name anything — an image, a
 * command, a language the slug cannot spell — keeps the id name.
 */
export const automaticWorktreeName = (text?: string): string => {
  const words = (text ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []
  let name = ''
  for (const word of words) {
    const next = name ? `${name}-${word}` : word
    if (next.length > NAMED_FROM_MESSAGE_MAX) break
    name = next
  }
  return name.length >= 3 ? name : `session-${crypto.randomUUID()}`
}

/** The words a message starts with, for naming: what the person typed, not the context riding along. */
export const messageText = (input: readonly { readonly type: string; readonly text?: string; readonly deskContext?: unknown }[]): string =>
  input.flatMap((part) => part.type === 'text' && typeof part.text === 'string' && !part.deskContext ? [part.text] : []).join(' ')
