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
 * Words that say nothing about which work a worktree holds: articles,
 * pronouns, prepositions, the politeness and auxiliaries a request is wrapped
 * in, and the nouns every task in a project shares ("the project", "the
 * code"). Left in, "Read the project README and …" named a worktree
 * `read-the-project-readme-and` and lost every word the task was about.
 */
const FILLER = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'nor', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'into', 'onto',
  'about', 'as', 'via', 'per', 'is', 'are', 'be', 'been', 'being', 'was', 'were', 'am', 'it', 'its', 'this', 'that',
  'these', 'those', 'there', 'here', 'i', 'me', 'my', 'we', 'our', 'us', 'you', 'your', 'they', 'them', 'their',
  'please', 'pls', 'can', 'could', 'would', 'should', 'will', 'shall', 'may', 'might', 'must', 'do', 'does', 'did',
  'so', 'then', 'also', 'just', 'some', 'any', 'all', 'let', 'lets', 's', 't', 'm', 're', 've', 'd', 'll', 'im',
  'want', 'need', 'like', 'help', 'make', 'sure', 'now', 'first', 'current', 'currently',
  'project', 'repo', 'repository', 'codebase', 'code',
])

/** A first clause that only orients ("Read the README and …", "Look at the code, then …"). */
const ORIENTING = new Set(['read', 'look', 'review', 'check', 'open', 'explore', 'study', 'skim', 'inspect', 'understand', 'familiarize', 'familiarise', 'see'])

/**
 * The name of the worktree a draft is given without asking (#2346's default
 * "New worktree"), read from the message that starts it: the words that say
 * what the work is, so the folder and the branch name it
 * (`harnessdesk/add-readme-install-steps`) rather than
 * `harnessdesk/session-0ae04771-…`. A first clause that only orients the
 * agent ("Read the project README and …") is skipped, filler words are
 * dropped, and the name stops at a whole word.
 *
 * Only the name changes. The host still keeps it under `harnessdesk/`, still
 * numbers a second one with the same words (`add-readme-2`), and still
 * deletes a session branch only when the session index vouches for it. A
 * message with too few plain letters or digits to name anything — an image, a
 * command, a language the slug cannot spell — keeps the id name.
 */
export const automaticWorktreeName = (text?: string): string => {
  const all = (text ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []
  // Skip an orienting first clause when something follows its "and" / "then".
  const joint = ORIENTING.has(all[0] ?? '') ? all.findIndex((word, index) => index > 0 && index < 10 && (word === 'and' || word === 'then')) : -1
  const task = joint > 0 && joint < all.length - 1 ? all.slice(joint + 1) : all
  const meaningful = task.filter((word) => !FILLER.has(word))
  const words = meaningful.length > 0 ? meaningful : all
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
