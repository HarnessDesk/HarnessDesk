import { describe, expect, it } from 'vitest'

import appSource from '../app/App.tsx?raw'
import { chordParts, SHORTCUTS, chordOf, shortcutFor } from './shortcuts'

/**
 * The one table, and the handler that is supposed to dispatch from it.
 *
 * `shortcuts.ts` says it is read by two places — the app shell's handler and
 * the Keyboard shortcuts page — and the page is generated from the table, so
 * that half cannot drift. The handler is a `switch` written by hand, and
 * nothing held the two together: a row could be added here, printed on the
 * settings page as a key that works, and answered by nothing at all. That is
 * the shape #254 was reported in — `navigateBack` and `navigateForward` had no
 * key, and adding one is worth exactly as much as the dispatch behind it.
 *
 * The App is read as text rather than rendered for the reason `chrome.test.ts`
 * gives: what is asserted is that the code *says* something, and mounting the
 * whole shell against a fake host to find it out would be a worse test of it.
 */

const chord = (key: string): { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean } => ({
  key,
  metaKey: true,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
})

const row = (action: string) => {
  const found = SHORTCUTS.find((one) => one.action === action)
  if (!found) throw new Error(`no ${action} row in the table`)
  return found
}

describe('the shortcut table', () => {
  it('offers Go to file on the app modifier without claiming modified or handled P chords', () => {
    expect(shortcutFor(chord('p'))?.action).toBe('go-to-file')
    expect(shortcutFor({ ...chord('p'), metaKey: false, ctrlKey: true })?.action).toBe('go-to-file')
    expect(shortcutFor({ ...chord('p'), shiftKey: true })).toBeNull()
    expect(shortcutFor({ ...chord('p'), altKey: true })).toBeNull()
    expect(shortcutFor({ ...chord('p'), defaultPrevented: true })).toBeNull()
  })
  it('toggles the window mode on Command-G while preserving handled and modified chords', () => {
    expect(shortcutFor(chord('g'))?.action).toBe('toggle-editor-mode')
    expect(shortcutFor({ ...chord('g'), defaultPrevented: true })).toBeNull()
    expect(shortcutFor({ ...chord('g'), shiftKey: true })).toBeNull()
    expect(chordOf(row('toggle-editor-mode'))).toBe('⌘G')
  })
  it('goes back to the message box on Command-J, from a terminal that passed the chord through', () => {
    expect(shortcutFor(chord('j'))?.action).toBe('focus-composer')
    expect(chordOf(row('focus-composer'))).toBe('⌘J')
    // A shell that spent the key (Control-J is a newline there) keeps it.
    expect(shortcutFor({ ...chord('j'), metaKey: false, ctrlKey: true, defaultPrevented: true })).toBeNull()
    expect(shortcutFor({ ...chord('j'), shiftKey: true })).toBeNull()
  })
  it('opens New Team with Shift while the plain chord still starts a session', () => {
    expect(shortcutFor({ ...chord('N'), shiftKey: true })?.action).toBe('new-team')
    expect(shortcutFor(chord('n'))?.action).toBe('new-session')
    expect(appSource).toMatch(/case 'new-team':[\s\S]*?projectRootOf\((?:snapshot\.)?workspace\)/)
  })
  it('finds in the conversation on ⌘F, and yields to a surface that has its own find', () => {
    expect(shortcutFor(chord('f'))?.action).toBe('find')
    expect(chordOf(row('find'))).toBe('⌘F')
    // The browser pane takes ⌘F in the capture phase and the editor marks it handled.
    expect(shortcutFor({ ...chord('f'), defaultPrevented: true })).toBeNull()
    expect(shortcutFor({ ...chord('f'), shiftKey: true })).toBeNull()
    expect(appSource).toMatch(/case 'find':[\s\S]*?dispatchEvent\(new CustomEvent\(FIND_EVENT\)\)/)
  })
  it('carries Back and Forward on ⌘[ and ⌘]', () => {
    expect(row('nav-back').key).toBe('[')
    expect(row('nav-forward').key).toBe(']')
    // Neither holds Shift: ⌘{ and ⌘} are a different chord and not ours.
    expect(row('nav-back').shift).toBeUndefined()
    expect(row('nav-forward').shift).toBeUndefined()
  })

  it('matches those chords, and only with the modifier held', () => {
    expect(shortcutFor(chord('['))?.action).toBe('nav-back')
    expect(shortcutFor(chord(']'))?.action).toBe('nav-forward')
    // Control: the same keys typed into a document are not a shortcut.
    expect(shortcutFor({ ...chord('['), metaKey: false })).toBeNull()
    expect(shortcutFor({ ...chord(']'), metaKey: false })).toBeNull()
    // Control: the matcher still answers for a chord that was always here.
    expect(shortcutFor(chord('b'))?.action).toBe('toggle-sidebar')
  })

  it('prints the brackets as themselves, where a letter is upper-cased', () => {
    expect(chordOf(row('nav-back'))).toBe('⌘[')
    expect(chordOf(row('nav-forward'))).toBe('⌘]')
    // Controls: the two shapes the bracket rows sit between.
    expect(chordOf(row('toggle-sidebar'))).toBe('⌘B')
    expect(chordOf(row('show-changes'))).toBe('⇧⌘D')
  })

  it('matches an Option chord only with Option held, and a plain chord only without it', () => {
    const base = { metaKey: true, ctrlKey: false, shiftKey: false }
    expect(shortcutFor({ ...base, key: '1', altKey: true, code: 'Digit1' })?.action).toBe('tile-1')
    expect(shortcutFor({ ...base, key: '¡', altKey: true, code: 'Digit1' })?.action).toBe('tile-1')
    // Without Option the same key is the nth conversation, not a tile.
    expect(shortcutFor({ ...base, key: '1', altKey: false, code: 'Digit1' })?.action).toBe('conversation-1')
    expect(shortcutFor({ ...base, key: 'k', altKey: true, code: 'KeyK' })).toBeNull()
    expect(shortcutFor({ ...base, key: 'Enter', altKey: true, code: 'Enter' })?.action).toBe('tile-expand')
  })

  it('leaves AltGr with a digit to type its character, where Windows reports it as Ctrl+Alt', () => {
    const altGr = { metaKey: false, ctrlKey: true, shiftKey: false, altKey: true, code: 'Digit1' }
    expect(shortcutFor({ ...altGr, key: '|', getModifierState: (key) => key === 'AltGraph' })).toBeNull()
    // Ctrl+Alt held as themselves, not as AltGr, is still the chord.
    expect(shortcutFor({ ...altGr, key: '1', getModifierState: () => false })?.action).toBe('tile-1')
  })
})

describe('moving between conversations (#2352)', () => {
  const arrow = (key: 'ArrowUp' | 'ArrowDown', altKey = true) =>
    ({ key, code: key, metaKey: true, ctrlKey: false, shiftKey: false, altKey })

  it('steps to the previous and next conversation on ⌥⌘↑ and ⌥⌘↓', () => {
    expect(shortcutFor(arrow('ArrowUp'))?.action).toBe('conversation-previous')
    expect(shortcutFor(arrow('ArrowDown'))?.action).toBe('conversation-next')
    expect(chordOf(row('conversation-previous'))).toBe('⌥⌘↑')
    expect(chordOf(row('conversation-next'))).toBe('⌥⌘↓')
    // Without Option the arrows are the text field's (⌘↑ is the top of a document).
    expect(shortcutFor(arrow('ArrowUp', false))).toBeNull()
  })

  it('jumps to the next conversation that needs you on ⇧⌘U, leaving ⌘U to the dashboard', () => {
    const shifted = { ...chord('u'), shiftKey: true }
    expect(shortcutFor(shifted)?.action).toBe('conversation-needs-you')
    expect(shortcutFor(chord('u'))?.action).toBe('usage')
    expect(chordOf(row('conversation-needs-you'))).toBe('⇧⌘U')
    expect(row('conversation-needs-you').label).toBe('Next conversation that needs you')
    expect(row('conversation-needs-you').group).toBe('Sessions')
    expect(appSource).toMatch(/case 'conversation-needs-you':\s*\n\s*goToNeedsYou\(\)/)
    expect(appSource).toMatch(/Nothing needs you right now\./)
  })

  it('jumps to the nth conversation on ⌘1 to ⌘9, apart from ⌥⌘1 to ⌥⌘4 which focus a tile', () => {
    for (let n = 1; n <= 9; n += 1) {
      expect(shortcutFor(chord(String(n)))?.action).toBe(`conversation-${n}`)
      expect(chordOf(row(`conversation-${n}`))).toBe(`⌘${n}`)
    }
    expect(shortcutFor({ ...chord('1'), altKey: true, code: 'Digit1' })?.action).toBe('tile-1')
    expect(shortcutFor({ ...chord('1'), metaKey: false })).toBeNull()
    expect(shortcutFor({ ...chord('1'), shiftKey: true })).toBeNull()
  })

  it('matches ⌘1 to ⌘9 by the physical digit key on layouts whose number row types punctuation (#2552)', () => {
    // AZERTY: the number row reports & é " ' ( - è _ ç without Shift.
    const azerty = ['&', 'é', '"', "'", '(', '-', 'è', '_', 'ç']
    azerty.forEach((key, index) => {
      const n = index + 1
      const event = { key, code: `Digit${n}`, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }
      // AZERTY's Digit6 types `-`, and ⌘- keeps meaning Smaller there.
      expect(shortcutFor(event)?.action).toBe(n === 6 ? 'zoom-out' : `conversation-${n}`)
    })
    // The chord still refuses Shift, and a letter key never falls back to a digit.
    expect(shortcutFor({ key: '1', code: 'Digit1', metaKey: true, ctrlKey: false, shiftKey: true, altKey: false })).toBeNull()
    expect(shortcutFor({ key: 'q', code: 'KeyA', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false })).toBeNull()
  })

  it('claims no chord a second row already holds', () => {
    const seen = new Map<string, string>()
    for (const one of SHORTCUTS) {
      const chordKey = JSON.stringify([one.controlOnly ?? false, one.shift ?? false, one.alt ?? false, one.alt ? one.code : one.key])
      expect(seen.get(chordKey), `${one.action} and ${seen.get(chordKey)} are the same chord`).toBeUndefined()
      seen.set(chordKey, one.action)
    }
  })

  it('is dispatched to the sidebar order, not to whatever happens to be on screen', () => {
    expect(appSource).toMatch(/case 'conversation-previous':\s*\n\s*openConversation\(stepConversation\(order, [^\n]*, -1\)\)/)
    expect(appSource).toMatch(/case 'conversation-next':\s*\n\s*openConversation\(stepConversation\(order, [^\n]*, 1\)\)/)
    expect(appSource).toMatch(/conversationAt\(order, Number/)
  })
})

describe('the handler behind the table', () => {
  it('answers every action the table declares', () => {
    // The rows that come in a run — tiles, the nth conversation — are answered by one prefix check, not a `case` each.
    const unanswered = SHORTCUTS.filter((one) => !/^(?:tile-|conversation-\d$)/.test(one.action) && !appSource.includes(`case '${one.action}':`))
    expect(
      unanswered.map((one) => one.action),
      'these chords are printed on the shortcuts page and dispatched by nothing',
    ).toEqual([])
    // The table is not empty, so the assertion above had something to check.
    expect(SHORTCUTS.length).toBeGreaterThan(8)
    expect(appSource).not.toMatch(/case 'tile-(?:1|2|3|4|expand)'/)
  })

  it('and the two new ones reach the store verbs they exist for', () => {
    // A `case` alone would pass the check above while calling nothing, which
    // is exactly the dead command #254 warns about.
    expect(appSource).toMatch(/case 'nav-back':\s*\n\s*if \((?:snapshot\.)?workbench\.navigation\.current\.kind === 'settings'\) void store\.leaveSettings\(\)/)
    expect(appSource).toMatch(/case 'nav-forward':\s*\n\s*if \((?:snapshot\.)?workbench\.navigation\.current\.kind !== 'settings'\) void store\.navigateForward\(\)/)
    // Controls: the source really was loaded, and the matcher can tell the
    // two verbs apart rather than passing on any `case` it finds.
    expect(appSource).toContain("case 'toggle-sidebar':")
    expect(appSource).not.toMatch(/case 'nav-back':\s*\n\s*void store\.navigateForward\(\)/)
  })
})

describe('a chord the focused surface already answered', () => {
  it('is not the window’s to run a second time', () => {
    expect(shortcutFor({ ...chord('['), defaultPrevented: true })).toBeNull()
    expect(shortcutFor({ ...chord(']'), defaultPrevented: true })).toBeNull()
    // Controls: unspent, the same two chords are still ours — the rule reads
    // the flag rather than withdrawing the keys.
    expect(shortcutFor(chord('['))?.action).toBe('nav-back')
    expect(shortcutFor(chord(']'))?.action).toBe('nav-forward')
  })

  it('holds for the whole table, not only the two that collide today', () => {
    // ⌘[ in the editor is the instance; the class is any window-wide chord
    // firing on top of a surface that has already spent the key.
    for (const one of SHORTCUTS) {
      const spent = {
        key: one.key,
        metaKey: true,
        ctrlKey: false,
        shiftKey: Boolean(one.shift),
        altKey: Boolean(one.alt),
        code: one.code,
        defaultPrevented: true,
      }
      expect(shortcutFor(spent), `${one.action} ran on an event something else had handled`).toBeNull()
    }
    // Control: with the flag down every row in the table still matches, so the
    // loop above cannot pass by the table being empty or the matcher broken.
    for (const one of SHORTCUTS) {
      const fresh = { key: one.key, metaKey: !one.controlOnly, ctrlKey: Boolean(one.controlOnly), shiftKey: Boolean(one.shift), altKey: Boolean(one.alt), code: one.code }
      expect(shortcutFor(fresh)?.action).toBe(one.action)
    }
  })

  it('and the window hands the event over whole, so the flag can be read', () => {
    // Destructuring the key and modifiers at the call site would drop the one
    // field that says somebody else got there first.
    expect(appSource).toMatch(/const shortcut = shortcutFor\(event\)/)
  })
})

it('writes the expand chord with the return glyph', () => {
  const expand = SHORTCUTS.find((shortcut) => shortcut.action === 'tile-expand')!
  expect(chordOf(expand)).toBe('⌥⌘↵')
})

it('keeps a named key in one keycap and joins the same parts for plain text', () => {
  const tab = { action: 'next', label: 'Next', key: 'tab', alt: true, shift: true, group: 'Window' as const }
  expect(chordParts(tab)).toEqual(['⌥', '⇧', '⌘', 'Tab'])
  expect(chordOf(tab)).toBe(chordParts(tab).join(''))
})

describe('stepping between the messages you sent', () => {
  const arrow = (key: 'ArrowUp' | 'ArrowDown', extra: object = {}) =>
    ({ key, code: key, metaKey: true, ctrlKey: false, shiftKey: true, altKey: false, ...extra })

  it('uses ⇧⌘↑ and ⇧⌘↓, apart from the sidebar walk on ⌥⌘↑ and ⌥⌘↓', () => {
    expect(shortcutFor(arrow('ArrowUp'))?.action).toBe('prompt-previous')
    expect(shortcutFor(arrow('ArrowDown'))?.action).toBe('prompt-next')
    expect(chordOf(row('prompt-previous'))).toBe('⇧⌘↑')
    expect(chordOf(row('prompt-next'))).toBe('⇧⌘↓')
    expect(shortcutFor(arrow('ArrowUp', { shiftKey: false, altKey: true }))?.action).toBe('conversation-previous')
    expect(shortcutFor(arrow('ArrowUp', { defaultPrevented: true }))).toBeNull()
  })

  it('is the window\'s only outside a text field', () => {
    expect(row('prompt-previous').outsideFields).toBe(true)
    expect(row('prompt-next').outsideFields).toBe(true)
    expect(appSource).toMatch(/!answersAt\(shortcut, event\.target\)\) return/)
  })
})

describe('the recent conversation chord', () => {
  const tab = (shiftKey = false) => ({ key: 'Tab', code: 'Tab', metaKey: false, ctrlKey: true, shiftKey, altKey: false })

  it('is Control-Tab, and Control-Shift-Tab the other way', () => {
    expect(shortcutFor(tab())?.action).toBe('recent-conversation')
    expect(shortcutFor(tab(true))?.action).toBe('recent-conversation-forward')
    expect(chordOf(row('recent-conversation'))).toBe('⌃Tab')
    expect(row('recent-conversation').label).toBe('Recent conversation')
  })

  it('is Control even on macOS, and never Command-Tab', () => {
    expect(shortcutFor({ ...tab(), ctrlKey: false, metaKey: true })).toBeNull()
    expect(shortcutFor({ ...tab(), altKey: true })).toBeNull()
  })

  it('stays out of the way of a surface that handled the key', () => {
    expect(shortcutFor({ ...tab(), defaultPrevented: true })).toBeNull()
  })
})
