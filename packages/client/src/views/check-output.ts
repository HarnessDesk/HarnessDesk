import { checkOutputOf, stripEscapes } from '@harnessdesk/protocol'

/**
 * What a check printed, as a person reads it. It is a command's own text, so it can hold anything a repository or a
 * tool wrote: escape sequences, control characters and the marks that turn a line's direction are dropped.
 */
export const printedText = (text: string): string =>
  stripEscapes(text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '')

/**
 * A failed check's output from its card, which is where the desk keeps it; null when it printed nothing. `quotable`
 * is what a line may be taken from: where only the end was kept, the first line is left out, as it may be a fragment.
 */
export const failedCheckOutput = (handoff: string | null | undefined): { readonly printed: string; readonly quotable: string; readonly cut: boolean } | null => {
  const kept = checkOutputOf(handoff)
  if (!kept) return null
  const printed = printedText(kept.raw).trimEnd()
  if (!printed.trim()) return null
  const next = printed.indexOf('\n')
  return { printed, quotable: !kept.cut ? printed : next < 0 ? '' : printed.slice(next + 1), cut: kept.cut }
}

const LINE = 120
/** The desk's own last word on a command it stopped for running too long. */
const STOPPED = /^It ran past [\d.]+s and was stopped\.$/
/** A line that says something passed, however much of its name reads like a failure. */
const PASSED = /^(?:✔|✓|√|ok\b|PASS\b|PASSED\b|--- PASS\b)|(?:\.\.\. ok|\bPASSED)(?: \[[^\]]*\])?$/
/** A bare heading: words between two rules, or a runner's title over its list. */
const HEADING = /^[=\-_*~#]{3,}.*[=\-_*~#]{3,}$|^(?:[✖✗✘×] )?(?:summary of all failing tests|failures|failed tests|failing tests):?$/i
/** Lines beside the point: a stack frame, a runner's totals, a package manager's epilogue. */
const ASIDE = /^(?:at |ℹ|#|>|\$ |ELIFECYCLE)|Command failed with exit code|\b(?:0|no) (?:errors?|fail(?:s|ed|ures?)?)\b/i
/** npm's own lines, and those of them that only say where to look. */
const NPM = /^npm (?:ERR!|error)\b/
const NPM_ASIDE = /^npm (?:ERR!|error)(?:$| (?:code|errno|syscall|path|command(?! failed)|workspace|location|npm)\b)|A complete log|To see a list/
const SYMBOL = /^(?:✖|✗|✘|✕|×|❌|not ok\b|--- FAIL\b)/
const FAILED = /^(?:FAIL|FAILED)\b|\bFAILED(?: \[[^\]]*\])?$/
const FAILURE = /error|fail|assert|expected|cannot|can[’']t|could not|not found|no such|missing|timed? ?out|refused|denied|exception|unreachable/i

const best = (lines: readonly string[]): string | undefined =>
  lines.find(line => SYMBOL.test(line)) ?? lines.find(line => FAILED.test(line)) ?? lines.find(line => FAILURE.test(line)) ?? lines.at(-1)

/**
 * The one line that best says what failed, cut to fit a headline. A command stopped for its time says that. Otherwise
 * a line a test runner marked as failed comes first, and is never passed over for what its words say; then one that
 * reads as a failure, then the last thing said, which is where most commands put their conclusion. npm's own lines,
 * and then the lines beside the point, are read only when there is nothing else. Null when all it printed is headings
 * and things that passed.
 */
export const tellingLine = (output: string): string | null => {
  const lines = output.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(line => /[\p{L}\p{N}]/u.test(line))
  const said = lines.filter(line => !PASSED.test(line) && !HEADING.test(line))
  const marked = lines.filter(line => (SYMBOL.test(line) || FAILED.test(line)) && !HEADING.test(line))
  const found = lines.findLast(line => STOPPED.test(line))
    ?? marked.find(line => SYMBOL.test(line)) ?? marked[0]
    ?? best(said.filter(line => !ASIDE.test(line) && !NPM.test(line)))
    ?? best(said.filter(line => NPM.test(line) && !NPM_ASIDE.test(line)))
    ?? best(said)
    // A runner's marked heading over its list is read last, where it is all there is.
    ?? lines.find(line => SYMBOL.test(line))
  if (!found) return null
  const chars = Array.from(found.replace(/ \(\d+(?:\.\d+)? ?m?s\)$/, ''))
  return chars.length > LINE ? `${chars.slice(0, LINE - 1).join('').trimEnd()}…` : chars.join('')
}
