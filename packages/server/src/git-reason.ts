/**
 * git's own reason, without the exec noise around it — the words after
 * "Could not merge x:" in a banner.
 *
 * Split on carriage returns as well as newlines: a verb that draws progress
 * overwrites its own line, so git's reason arrives as
 * `Rebasing (1/1)\rerror: could not apply …`. Reading whole lines only, that
 * one does not *start* with `error:` — and the fallback then reports
 * "Command failed: git -C /long/path rebase main", which tells a person the
 * command they did not type and nothing about what went wrong.
 *
 * Only `error:` and `fatal:` lines are kept, with one exception: a kept line
 * that ends in a colon introduces a list, and git indents that list beneath
 * it. "The following untracked working tree files would be overwritten by
 * merge:" with nothing after the colon told a person there were files and
 * not which, so the indented names come along — the first
 * `GIT_REASON_NAMES`, then how many more. git's own advice after the list
 * ("Please move or remove them before you merge.", "Aborting") speaks of
 * commands; for the two cases a person meets most, one sentence says what to
 * do instead.
 */
export const GIT_REASON_NAMES = 5

/** The sentence a reason ends with, when it is one a person can act on. */
const adviceFor = (reason: string): string | null => {
  const untracked = /untracked working tree files would be (?:overwritten|removed) by (\w+)/i.exec(reason)
  if (untracked) {
    return untracked[1] === 'checkout'
      ? 'Move, commit or delete those files in this checkout, then switch again.'
      : 'Move, commit or delete those files in the checkout being merged into, then merge again.'
  }
  const local = /local changes to the following files would be overwritten by (\w+)/i.exec(reason)
  if (local) {
    return local[1] === 'checkout'
      ? 'Commit or stash those changes in this checkout, then switch again.'
      : 'Commit or stash those changes in the checkout being merged into, then merge again.'
  }
  return null
}

const listed = (names: readonly string[]): string => {
  const shown = names.slice(0, GIT_REASON_NAMES)
  const more = names.length - shown.length
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ')
}

export const gitReason = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error)
  // A CRLF ends a line twice; the empty piece between is not a line.
  const lines = text.split(/[\n\r]/).filter((line) => line.length > 0)
  const kept: string[] = []
  for (let at = 0; at < lines.length; at += 1) {
    const line = (lines[at] ?? '').trim()
    if (!/^(error|fatal):/.test(line)) continue
    const reason = line.replace(/^(error|fatal):\s*/, '')
    if (!reason.endsWith(':')) {
      kept.push(reason)
      continue
    }
    // The list git indents under a line that introduces one.
    const names: string[] = []
    while (at + 1 < lines.length && /^\s+\S/.test(lines[at + 1] ?? '')) {
      at += 1
      names.push((lines[at] ?? '').trim())
    }
    kept.push(names.length > 0 ? `${reason} ${listed(names)}.` : reason)
  }
  if (kept.length === 0) return text.split('\n')[0] ?? text
  const advice = kept.map(adviceFor).find((sentence): sentence is string => sentence !== null)
  return advice ? `${kept.join(' ')} ${advice}` : kept.join(' ')
}

/** `Updating files:  66% (4461/6762)`: what Git draws while it works, never why it stopped. */
const PROGRESS = /\b\d{1,3}% \(\d+\/\d+\)/

/**
 * What git actually said, rather than "Command failed: git -C /long/path …".
 *
 * A verb that draws progress overwrites its own line, so the reason arrives
 * after a carriage return; splitting on both terminators is the only way to
 * reach it. See the same trap in `git-actions.ts`. The progress itself is left
 * out: one long checkout draws thousands of characters of it.
 */
export const gitSaid = (error: unknown): string => {
  const { stderr, stdout, killed, code } = (error ?? {}) as { stderr?: string; stdout?: string; killed?: boolean; code?: unknown }
  if (killed && code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'git took too long.'
  const said = `${stderr ?? ''}\n${stdout ?? ''}`
    .split(/[\n\r]+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^hint:/i.test(line) && !PROGRESS.test(line) && !/^(Preparing worktree \(|HEAD is now at )/.test(line))
  return said.length > 0 ? said.join(' ') : stderr ? 'git did not say why.' : error instanceof Error ? error.message : String(error)
}
