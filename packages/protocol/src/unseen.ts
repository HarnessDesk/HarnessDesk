/**
 * Characters nobody sees, written by their number: `‹U+200B›`.
 *
 * A command, a path or an address that holds one reads as something it is not:
 * two names that look alike, or a line whose order is turned around. A phone's
 * card and the desk's own write such a character the same way. What runs, or
 * what is sent back to the agent, keeps the character.
 */

/** A character nobody sees, or that turns the order of the ones around it. One that joins two pictures into one is seen. */
export const UNSEEN = /[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]|\u200D(?!\p{Extended_Pictographic})|(?<!\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]{0,2})\u200D/gu

export const byNumber = (char: string): string => `‹U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›`

/** The same in one line about a request, where a line break or a control character would make it read as two. */
export const UNSEEN_IN_A_LINE = new RegExp(String.raw`${UNSEEN.source}|[\p{Cc}\p{Zl}\p{Zp}]|(?!\u200D)\p{Cf}`, 'gu')
export const unseenByNumber = (line: string): string => line.replace(UNSEEN_IN_A_LINE, byNumber)
export const withoutUnseen = (line: string): string => line.replace(UNSEEN_IN_A_LINE, '')
