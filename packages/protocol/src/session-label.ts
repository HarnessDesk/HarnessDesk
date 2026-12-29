import { CHAT_NAME_WIDTH, chatNameOf } from './chat-name.js'
import { isAgentMessageSource, isHandoffSource, openingOf, openingOfContent, opensEnvelope, splitContextContent } from './context-envelope.js'
import type { UserContent } from './items.js'
import type { Session } from './session.js'

/**
 * A message that is only a command — `/compact`, `/pence-check`, `/review:pr` — says what to run, not what the
 * conversation is about, so it names nothing (#2416). A command with words after it, or a path, is not bare.
 */
export const isBareCommand = (line: string | null | undefined): boolean =>
  line != null && /^\/[A-Za-z0-9][\w:.-]*$/.test(line.trim())

/**
 * `openingOfContent`, for naming: a message that is only a command names nothing, and the next one may. Judged on the
 * whole typed message, not its first line: `/review` with instructions under it says something.
 */
export const namingOpeningOf = (content: readonly UserContent[]): string => {
  const opening = openingOfContent(content)
  if (!isBareCommand(opening)) return opening
  const typed = splitContextContent(content).text.trim()
  return isBareCommand(typed) ? '' : opening
}

/** Where the agents and the host cut the line they keep of a first message. */
const KEPT_LINE = 120

/**
 * The line a chat's title or its kept first message is read as, with any context block HarnessDesk prepended (a
 * hand-off packet, a referenced conversation) stripped, since that block was written for the model, not for the list.
 * A message that is only blocks — a hand-off sent with nothing typed — is called by its first block's label, which is
 * how the host, the adapters and the Cursor bridge name it too (`openingOf`, #186).
 */
const lineOf = (raw: string | null | undefined): string => {
  const text = openingOf(raw?.trim() ?? '')
  // An agent's own title may be a truncated block with no closing tag —
  // the splitter leaves it whole: all envelope, no name. What counts as an
  // envelope is the protocol's to say, not a fourth copy of the pattern
  // here: words that only start with it, `<context-free grammars`, are a
  // name (review of #207, round 1; #224).
  const candidate = opensEnvelope(text) ? '' : text
  return candidate.split('\n').find((line) => line.trim() !== '')?.trim() ?? ''
}

/**
 * The name somebody gave a chat. An agent that has none lists some chats by the person's own message again, whole or cut:
 * that is what was typed, not a name, so it gives way to the short one made of the kept line. A short title that is only
 * the message's first words may be a name somebody chose, and stands.
 */
const givenName = (title: string | null | undefined, preview: string | null | undefined): string => {
  const titled = lineOf(title), said = lineOf(preview)
  if (!titled || !said) return titled
  const end = /\s*(?:…|\.\.\.)$/, one = titled.toLocaleLowerCase(), two = said.toLocaleLowerCase().replace(end, ''), begun = one.replace(end, '')
  if (begun === two || begun !== one && begun !== '' && two.startsWith(begun)) return ''
  return titled.length > CHAT_NAME_WIDTH && (one.startsWith(two) || two.startsWith(one)) ? '' : titled
}

/** The short name of a chat from the line kept of its first message (`chatNameOf`), or that line where the desk wrote it. */
const nameFrom = (line: string): string => {
  if (isHandoffSource(line)) {
    const [, from = '', chat = '', end = ''] = /^([^“]*“)([^“”]*)(.*)$/s.exec(line) ?? []
    return chat.length > CHAT_NAME_WIDTH ? `${from}${chatNameOf(chat)}${end || '”'}` : line
  }
  if (isAgentMessageSource(line)) return line
  // A line that was cut can end in half a word, which must not end the name.
  const left = line.length >= KEPT_LINE - 1
  return chatNameOf(left ? line.replace(/(?<=\S)\s+\S*$/, '') : line, left) || line
}

/**
 * A conversation's display name, everywhere one is shown. A name somebody gave it, the person or its agent, stands as
 * it is. Otherwise the desk makes a short one from the person's first words (`chatNameOf`); the words themselves are
 * `sessionOpening`, for the row's hover and for a search.
 */
export const sessionLabel = (
  title: string | null | undefined,
  preview: string | null | undefined,
  fallback = 'Untitled session',
): string => {
  const titled = givenName(title, preview)
  if (titled) return titled
  const line = lineOf(preview)
  return line ? nameFrom(line) : fallback
}

/**
 * Whether somebody named the chat, the person or its agent. A title that is only the kept line again, or the short name
 * the desk makes of it, is nobody's.
 */
export const isNamed = (title: string | null | undefined, preview: string | null | undefined): boolean => {
  const titled = givenName(title, preview), line = lineOf(preview)
  return titled !== '' && titled !== line && titled !== nameFrom(line)
}

/** What a chat's short name was made from: the whole line, as its person typed it. Null where somebody named the chat. */
export const sessionOpening = (title: string | null | undefined, preview: string | null | undefined): string | null => {
  const titled = givenName(title, preview), line = lineOf(preview)
  // The desk writes its short name into an agent's own list where that list would show something else.
  return line && (!titled || titled === nameFrom(line)) ? line : null
}

/** The lines a search by name looks through: the name a chat shows, and the whole line its person began it with. */
export const labelLines = (title: string | null | undefined, preview: string | null | undefined): readonly string[] =>
  [...new Set([sessionLabel(title, preview, ''), lineOf(preview)])].filter(Boolean)

/** Whether the words are in a chat's name or in its first line: a short name hides nothing from a search. */
export const labelMatches = (title: string | null | undefined, preview: string | null | undefined, needle: string): boolean =>
  labelLines(title, preview).some((line) => line.toLocaleLowerCase().includes(needle.trim().toLocaleLowerCase()))

/**
 * How the opening message is called, for a row with no name yet, by the rule
 * every adapter's preview follows (`openingOf`): the person's first line, or
 * for a message that's only blocks, the block that says what the
 * conversation is. It reads every text block of a message, because the
 * composer puts attached context in blocks of its own before the typed words.
 * The first message that says anything answers (review of #231).
 */
export const firstAsk = (session: Session): string | null => {
  for (const turn of session.turns) {
    for (const item of turn.items) {
      if (item.type !== 'userMessage') continue
      const opening = namingOpeningOf(item.content)
      if (opening) return opening
    }
  }
  return null
}

/**
 * Numbers for conversations in one list whose label repeats an earlier one's.
 *
 * Two conversations started side by side on the same ask are named alike by
 * their agent ("Sleep 20 seconds test" twice, blind test round 25), and the
 * list could not tell them apart. The first to start keeps its name; each
 * later one is numbered from 2 in the order they started. Only the list's
 * drawing changes: the agent's name for the conversation is left as it is.
 */
export const repeatedLabelNumbers = (
  rows: readonly { readonly key: string; readonly label: string; readonly createdAt: number }[],
): ReadonlyMap<string, number> => {
  const byLabel = new Map<string, { readonly key: string; readonly createdAt: number }[]>()
  for (const row of rows) {
    const same = row.label.trim().toLocaleLowerCase()
    if (!same) continue
    byLabel.set(same, [...(byLabel.get(same) ?? []), row])
  }
  const numbers = new Map<string, number>()
  for (const alike of byLabel.values()) {
    if (alike.length < 2) continue
    alike.sort((a, b) => a.createdAt - b.createdAt || a.key.localeCompare(b.key))
    alike.forEach((row, index) => { if (index > 0) numbers.set(row.key, index + 1) })
  }
  return numbers
}
