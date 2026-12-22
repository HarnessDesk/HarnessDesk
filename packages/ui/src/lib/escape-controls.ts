/**
 * Control and invisible characters as visible escapes, so a line cannot hide
 * part of itself from the person approving it: a terminal sequence that
 * sanitizing would drop, a bidi override that reorders what is drawn, a
 * zero-width character. A command keeps its line breaks and tabs as layout;
 * a folder has none.
 */
export const escapeControls = (value: string, { keepLayout }: { keepLayout: boolean }): string =>
  value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, (character) => {
    if (keepLayout && (character === '\n' || character === '\t')) return character
    const point = character.codePointAt(0)!
    return point <= 0xffff ? `\\u${point.toString(16).padStart(4, '0')}` : `\\u{${point.toString(16)}}`
  })
