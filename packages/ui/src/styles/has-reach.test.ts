import { expect, it } from 'vitest'

/**
 * A `:has()` that styles something further in must name what it styles.
 *
 * When an element is added anywhere, the browser asks every `:has()` above it
 * what may look different now, and restyles all of it. A rule that ends in
 * `*`, in `:first-child` or in `[data-slot='…']` (the browser keys on the
 * attribute, not on its value) answers "everything in the window": seventeen
 * such rules, all of them about the sidebar and a card's rows, made each row
 * put into a chat restyle the whole chat, half a second at two thousand turns.
 *
 * So a rule that reaches down from a `:has()` ends in a class or an attribute
 * of its own. Or it puts the `:has()` on the styled element itself, or lets
 * the outer element set a custom property its content inherits.
 */
const sheets = import.meta.glob<string>('../**/*.css', { query: '?raw', import: 'default', eager: true })
const sources = import.meta.glob<string>(['../**/*.tsx', '!../**/*.test.tsx'], { query: '?raw', import: 'default', eager: true })

/** Splits at `mark` outside brackets, so an argument's own commas and spaces stay in it. */
const split = (text: string, mark: RegExp): string[] => {
  const parts = ['']
  let depth = 0
  for (const letter of text) {
    if (letter === '(' || letter === '[') depth++
    if (letter === ')' || letter === ']') depth--
    if (depth === 0 && mark.test(letter)) parts.push('')
    else parts[parts.length - 1] += letter
  }
  return parts.map(part => part.trim()).filter(Boolean)
}

/** What the last part of a selector is found by, its `:has()` and `:not()` arguments aside. */
const reachesEverything = (selector: string): boolean => {
  const parts = split(selector, /[\s>+~]/)
  const last = parts.pop() ?? ''
  if (!parts.some(part => part.includes(':has('))) return false
  const choices = /:(?:is|where)\((.*)\)/.exec(last)?.[1]
  if (choices && split(choices, /,/).every(choice => /[.#][^\s]*$/.test(choice))) return false
  const own = last.replace(/:(?:has|not|is|where)\((?:[^()]|\([^()]*\))*\)/g, '')
  if (/[.#]/.test(own)) return false
  const [first] = own.match(/\[[\w-]+/) ?? []
  return first === undefined ? !/^[a-z]/.test(own) : first === '[data-slot'
}

const broad = (css: string): string[] => {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '')
  // Printing lays the window out afresh anyway, and its rules are not asked on screen.
  const screen = plain.replace(/@media print\s*\{(?:[^{}]|\{[^{}]*\})*\}/g, '')
  return [...screen.matchAll(/([^{};]+)\{/g)].flatMap(([, selectors]) => split(selectors!, /,/)).filter(reachesEverything)
}

it('tells a rule that reaches the whole window from one that names what it styles', () => {
  expect(broad('.a:has(.b) * {}')).toHaveLength(1)
  expect(broad('.a:has(.b) > span > :first-child {}')).toHaveLength(1)
  expect(broad(".a:has(.b) [data-slot='label'], .c {}")).toHaveLength(1)
  expect(broad(".a:has(.b) .label, .a:has(> .b, .c) [data-label][data-slot='x'] {}")).toEqual([])
  expect(broad('.a:has(.b) > :is(.c, .d) {}')).toEqual([])
  expect(broad(".a > :first-child:has(~ [data-slot='x']) {}")).toEqual([])
})

it('no rule that reaches down from a :has() makes the browser restyle the window', () => {
  const found = Object.entries(sheets).flatMap(([file, css]) => broad(css).map(selector => `${file}: ${selector}`))
  expect(found).toEqual([])
})

it('no utility does it either', () => {
  // `group-has-…/name:` compiles to `:is(:where(.group):has(…) *)`.
  const found = Object.entries(sources).flatMap(([file, text]) => /\b(?:group|peer)-has-/.test(text) ? [file] : [])
  expect(found).toEqual([])
})
