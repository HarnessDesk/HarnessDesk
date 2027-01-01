import { byNumber, UNSEEN_IN_A_LINE } from '@harnessdesk/protocol'

/* Letters and marks a font draws as nothing. */
const BLANK = String.raw`[\u034F\u115F\u1160\u17B4\u17B5\u2800\u3164\uFFA0]|\p{Cs}`
/*
 * A variation selector picks how a picture, a symbol or a Han character is drawn, and makes a keycap of a digit. After
 * anything else, a plain keyboard symbol too, it is only there: two names that differ in one read the same.
 */
const SELECTOR = String.raw`(?<!\p{Extended_Pictographic}|(?![\0-\x7F])\p{S}|\p{Script=Han})[\uFE00-\uFE0F\u{E0100}-\u{E01EF}](?!(?<=[0-9#*]\uFE0F)\u20E3)`
/* Another space than the keyboard's: it is part of a name where that one would end it. */
const OTHER_SPACE = String.raw`(?! )\p{Zs}`
const UNSEEN = new RegExp(`${UNSEEN_IN_A_LINE.source}|${BLANK}|${SELECTOR}`, 'gu')
const UNSEEN_OR_SPACE = new RegExp(`${UNSEEN.source}|${OTHER_SPACE}`, 'gu')

/**
 * Control and invisible characters by their number, as a phone's card writes
 * them (`‹U+200B›`), so a line cannot hide part of itself from the person
 * approving it: a terminal sequence that sanitizing would drop, a bidi override
 * that reorders what is drawn, a zero-width character. A command keeps its line
 * breaks and tabs as layout; a folder has none. `spaces` also names a space
 * that is not the keyboard's, for text a program reads.
 */
export const escapeControls = (value: string, { keepLayout, spaces = false }: { keepLayout: boolean; spaces?: boolean }): string =>
  value.replace(spaces ? UNSEEN_OR_SPACE : UNSEEN, character => keepLayout && (character === '\n' || character === '\t') ? character : byNumber(character))

/** The same in one line of a change, whose tabs and line end are told of where they change. */
export const lineShown = (line: string): string =>
  line.replace(UNSEEN, character => character === '\t' || character === '\r' ? character : byNumber(character))

const terminalKeys: Readonly<Record<string, string>> = {
  '\t': 'Tab',
  '\n': 'Enter',
  '\r': 'Enter',
  '\x1b': 'Esc',
  '\x7f': '^?',
}

/** Make terminal input readable without changing the value being approved. */
export const terminalInputShown = (input: string): string => escapeControls(
  input.replace(/[\x00-\x1f\x7f]/g, character => {
    const key = terminalKeys[character]
    if (!key) return '^' + String.fromCharCode(character.charCodeAt(0) + 64)
    return input.length === 1 || key.startsWith('^') ? key : '[' + key + ']'
  }),
  { keepLayout: false, spaces: true },
)
