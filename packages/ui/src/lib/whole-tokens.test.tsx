import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'

import { PageTitle } from '../design/patterns/PageOptions'
import { Row } from '../design/patterns/Settings'

const whole = (html: string): string[] => {
  const host = document.createElement('div')
  host.innerHTML = html
  return [...host.querySelectorAll('[data-slot="code-token"]')].map(one => one.textContent ?? '')
}

it('keeps a flag whole in a page title and a row title, as the Teams board does', () => {
  const title = 'add a --json output flag and a --since DATE filter, with tests'
  const page = renderToStaticMarkup(<PageTitle title={title} />)
  expect(whole(page)).toEqual(['--json', '--since'])
  const row = renderToStaticMarkup(<Row title="UTF-8 BOM makes --since drop a dated first line" />)
  expect(whole(row)).toEqual(['--since'])
  // A title that is a node is the caller's own.
  expect(whole(renderToStaticMarkup(<PageTitle title={<b>{title}</b>} />))).toEqual([])
})
