/**
 * A Windows command as a person would type it.
 *
 * Codex reports every command as one string, its words joined with POSIX
 * shell quoting, on Windows too. There a word with a backslash is quoted and
 * each backslash doubled, so a plain PowerShell call reached the person as
 * `"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command
 * Get-Date`, on the desk's card, in its history and on the phone (#2699).
 *
 * When the command runs in a Windows folder, the words are read back from that
 * quoting and joined again the way Windows quotes them, so each backslash is
 * shown once. Only a string that is nothing but quoted words is rewritten: a
 * pipe, a redirect, a variable, a bare backslash, or an escape the POSIX
 * quoting would never write means the string is not such a join, and it is
 * shown exactly as Codex sent it.
 */

/** A folder on a Windows drive or share: `C:\…`, `C:/…` or `\\server\…`. */
export const isWindowsFolder = (cwd: string | null | undefined): boolean =>
  !!cwd && (/^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith('\\\\'))

/** Characters POSIX quoting always quotes, so one left bare means the string is not a quoted join. */
const BARE_SPECIAL = /[\\'"$`;&|<>(){}*?[\]~#!\n\r]/

/** The words of a string that is POSIX-quoted words and nothing else, or null. */
const quotedWords = (text: string): string[] | null => {
  const words: string[] = []
  let word: string | null = null
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!
    if (char === "'") {
      const close = text.indexOf("'", at + 1)
      if (close === -1) return null
      word = (word ?? '') + text.slice(at + 1, close)
      at = close
    } else if (char === '"') {
      let inside = ''
      let end = at + 1
      for (; end < text.length && text[end] !== '"'; end++) {
        const c = text[end]!
        if (c === '\\') {
          // Inside double quotes the quoting escapes exactly these; any other pair was not written by it.
          const next = text[end + 1]
          if (next === undefined || !'\\"$`'.includes(next)) return null
          inside += next
          end++
        } else if (c === '$' || c === '`') return null
        else inside += c
      }
      if (end >= text.length) return null
      word = (word ?? '') + inside
      at = end
    } else if (char === ' ' || char === '\t') {
      if (word !== null) words.push(word)
      word = null
    } else if (BARE_SPECIAL.test(char)) return null
    else word = (word ?? '') + char
  }
  if (word !== null) words.push(word)
  return words.length > 0 ? words : null
}

/** Whether a word needs quotes to be typed as one word at a Windows prompt. */
const NEEDS_QUOTES = /[\s"&|<>^;$`(){}@#,']/

/** One word quoted as Windows reads a command line: backslashes stay single unless they come before a quote. */
const windowsWord = (word: string): string => {
  if (word !== '' && !NEEDS_QUOTES.test(word)) return word
  let out = '"'
  let slashes = 0
  for (const char of word) {
    if (char === '\\') {
      slashes++
      continue
    }
    if (char === '"') out += '\\'.repeat(slashes * 2 + 1) + '"'
    else out += '\\'.repeat(slashes) + char
    slashes = 0
  }
  return `${out}${'\\'.repeat(slashes * 2)}"`
}

/** The command as typed on Windows when it runs in a Windows folder; otherwise, or when it cannot be read, as sent. */
export const typedCommand = (command: string, cwd: string | null | undefined): string => {
  if (!isWindowsFolder(cwd)) return command
  const words = quotedWords(command.trim())
  return words === null ? command : words.map(windowsWord).join(' ')
}
