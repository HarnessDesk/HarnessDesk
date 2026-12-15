import { expect, it } from 'vitest'

import css from './TurnFiles.module.css?raw'

/**
 * The files card's header in a narrow column, held to the stylesheet: jsdom
 * lays nothing out, so a rendered test cannot see a chip run past its box.
 */
const block = (selector: string): string => {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const found = new RegExp(`(?:^|})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(source)
  expect(found, `${selector} is gone from this stylesheet`).not.toBeNull()
  return found![1]!
}

it('wraps the verdict’s chips under its words, so the commit hash never runs under the actions', () => {
  // On one line, "Committed abc1234" ran past the title's box and printed under Review.
  expect(block('.titleLine')).toMatch(/flex-wrap:\s*wrap/)
  expect(block('.title')).toMatch(/min-width:\s*0/)
  expect(block('.head')).toMatch(/flex-wrap:\s*wrap/)
})
