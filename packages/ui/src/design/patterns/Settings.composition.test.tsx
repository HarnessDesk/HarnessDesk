import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Row, Rows } from './Settings'
import styles from './Settings.module.css'
import sheet from './Settings.module.css?raw'

it('shares the title inset with the row body and avoids a second inset for its caption', () => {
  const box = document.createElement('div')
  box.innerHTML = renderToStaticMarkup(<Rows><Row title="Report" body={<Row density="compact" title="After" />} /></Rows>)
  const body = box.querySelector('[data-slot="row-body"]')
  expect(body?.previousElementSibling?.textContent).toBe('Report')
  expect(body?.querySelector('[data-density="compact"]')?.textContent).toBe('After')
  const padding = (selector: string) => sheet.split('\n' + selector + ' {')[1]?.split('}')[0]?.match(/padding: ([^;]+);/)?.[1]
  expect(padding('.rowBody')).toBeDefined()
  expect(padding('.rowBody')).toBe(padding('.row'))
  expect(sheet).toMatch(/\.rowBody \.row\[data-density='compact'\] \{\s*padding-inline: var\(--hd-space-0\)/)
})

it('keeps ordinary row cards after decision details move into transcript prose', () => {
  const box = document.createElement('div'); box.innerHTML = renderToStaticMarkup(<Rows><Row title="Setting" /></Rows>)
  expect(box.firstElementChild?.className).toBe(styles.rows)
  expect(box.firstElementChild?.getAttribute('data-slot')).toBe('rows')
  expect(sheet).not.toContain("data-variant='inset'")
})
