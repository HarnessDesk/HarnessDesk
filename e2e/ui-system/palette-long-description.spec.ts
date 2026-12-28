import { expect, test } from '@playwright/test'
import { mountFocusFixture } from './focus-ring-fixture'

// A skill whose description runs to forty words: the row in search still reads
// name first, the name whole, then at most one line of what it does.

const skills = [{
  name: 'release-notes-writer',
  description: 'Reads the commit history since the last tag, groups the changes by what a person would notice, writes the notes in plain language, checks every claim against the diff, and leaves the draft beside the changelog for you to read before anything is published.',
}, {
  name: 'example-templates:artifact-template-quarterly-operating-model',
  description: 'Builds a model from the revenue history of past quarters, with every assumption listed on its own sheet so that each one can be read, questioned and changed without touching a formula anywhere else in the workbook.',
}]

for (const width of [1440, 720]) {
  test(`a long skill description never takes the name’s place in search, at ${width}`, async ({ page }) => {
    await mountFocusFixture(page)
    await page.setViewportSize({ width, height: 900 })
    await page.evaluate((held) => {
      const store = (window as unknown as { __hdPreview: { store: { patch: (value: object) => void } } }).__hdPreview.store
      store.patch({ skills: held })
    }, skills)
    await page.getByRole('button', { name: 'Open palette', exact: true }).click()
    const panel = page.getByRole('dialog', { name: 'Command palette' })
    await panel.getByRole('searchbox').fill('history')

    for (const { name } of skills) {
      const row = panel.getByRole('option', { name: new RegExp(`^/${name}`) })
      await row.scrollIntoViewIfNeeded()
      const read = await row.evaluate((node) => {
        const box = (part: string) => node.querySelector<HTMLElement>(`[data-palette-result-${part}]`)!
        const title = box('title'), meta = box('meta')
        const at = (element: Element) => element.getBoundingClientRect()
        return {
          // Nothing of the name is cut, sideways or by the row.
          nameCut: title.scrollWidth - title.clientWidth,
          nameInside: at(title).top >= at(node).top && at(title).bottom <= at(node).bottom && at(title).width > 0,
          nameFirst: at(title).left < at(meta).left || at(title).top < at(meta).top,
          lines: Math.round(at(meta).height / parseFloat(getComputedStyle(meta).lineHeight)),
          // The description stays inside the row too.
          spill: Math.max(0, Math.round(at(meta).right - at(node).right), Math.round(at(meta).bottom - at(node).bottom)),
        }
      })
      expect(read, name).toEqual({ nameCut: 0, nameInside: true, nameFirst: true, lines: 1, spill: 0 })
      // What the line cuts is on hover.
      await expect(row).toHaveAttribute('title', new RegExp(skills.find((one) => one.name === name)!.description.slice(-40)))
    }
  })
}
