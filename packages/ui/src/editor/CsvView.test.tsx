import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CsvView, type CsvViewProps } from './CsvView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement, root: Root
beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })
const draw = (props: CsvViewProps) => act(() => root.render(<CsvView {...props} />))
const texts = (selector: string) => [...container.querySelectorAll(selector)].map(one => one.textContent)

it('draws the first record as the header and every cell as text', () => {
  draw({ text: 'name,note\nAda,"<img src=x onerror=alert(1)>"\n' })
  expect(texts('thead th')).toEqual(['#', 'name', 'note'])
  expect(texts('th[scope=row]')).toEqual(['1'])
  expect(container.querySelector('img')).toBeNull()
  expect(texts('td')[0]).toBe('Ada')
})

it('pads ragged rows to one grid', () => {
  draw({ text: 'a,b,c\n1\n' })
  expect(container.querySelectorAll('td')).toHaveLength(3)
})

it('says how many rows were left out', () => {
  draw({ text: 'h\n1\n2\n3\n4', maxRows: 3 })
  expect(container.textContent).toContain('Showing the first 3 rows. 2 more rows are in the source.')
})

it('reads tab-separated text', () => {
  draw({ text: 'a\tb\n1\t2', delimiter: '\t' })
  expect(texts('thead th')).toEqual(['#', 'a', 'b'])
})

it('says so for an empty file', () => {
  draw({ text: '' })
  expect(container.textContent).toContain('This file is empty.')
})

it('keeps the exact contents of long paths and separator-heavy values', () => {
  const path = '/work/' + 'workspace/'.repeat(20)
  const many = '/a'.repeat(300)
  draw({ text: 'path,other\n' + path + ',' + many })
  expect(texts('td')).toEqual([path, many])
  expect(container.querySelector('td wbr')).not.toBeNull()
})
