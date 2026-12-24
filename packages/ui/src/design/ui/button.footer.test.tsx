import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { compile } from 'tailwindcss'
import themeSheet from 'tailwindcss/theme.css?raw'
import utilitiesSheet from 'tailwindcss/utilities.css?raw'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { ConfirmDialog } from '../patterns/ConfirmDialog'
import { Dialog } from '../patterns/ModalDialog'
import snapshot from '../tokens.snapshot.txt?raw'
import { Button, buttonVariants } from './button'

/**
 * A dialog's footer has one act, and one look for every other answer.
 *
 * The confirm is filled — ink, or red when it destroys — and every other
 * answer wears the grey plate. Two things had broken that: a destructive
 * confirm's act was the soft red-text button, the same weight as the Keep
 * beside it (two equal ghosts, no default), and a disabled primary was drawn
 * at half opacity, a mid-grey slab that reads as the secondary button.
 *
 * Utilities are compiled by Tailwind itself for the classes the rendered
 * buttons wear, as `dialog.test.tsx` does, so what is asserted is what the
 * engine would apply.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  for (const style of [...document.head.querySelectorAll('style')]) style.remove()
})

const applyUtilities = async (classes: readonly string[]): Promise<void> => {
  const compiler = await compile([themeSheet, utilitiesSheet].join('\n'), { base: '/' })
  const style = document.createElement('style')
  style.textContent = compiler.build([...classes])
  document.head.append(style)
}

const classesIn = (scope: ParentNode): string[] =>
  [...new Set([...scope.querySelectorAll('button')].flatMap((one) => one.className.split(/\s+/).filter(Boolean)))]

const byText = (scope: ParentNode, text: string): HTMLButtonElement => {
  const found = [...scope.querySelectorAll('button')].find((one) => one.textContent === text)
  if (!found) throw new Error(`no button "${text}"`)
  return found
}

/* Filled means a ground of its own: anything but transparent. */
const filled = (button: HTMLElement): boolean => {
  const ground = getComputedStyle(button).backgroundColor
  return ground !== '' && ground !== 'transparent' && ground !== 'rgba(0, 0, 0, 0)'
}

it('a destructive confirm acts with a filled red button and keeps with a grey one', async () => {
  act(() => root.render(
    <ConfirmDialog title="Remove worktree" confirmLabel="Remove worktree" tone="destructive" onConfirm={() => {}} onCancel={() => {}}>
      The folder goes.
    </ConfirmDialog>,
  ))
  const act_ = byText(document, 'Remove worktree')
  const keep = byText(document, 'Keep')
  await applyUtilities(classesIn(document))
  expect(act_.getAttribute('data-variant')).toBe('danger')
  expect(getComputedStyle(act_).backgroundColor).toContain('--hd-btn-danger-fill')
  expect(filled(keep), 'Keep stands on a plate of its own').toBe(true)
  expect(keep.getAttribute('data-variant')).toBe('secondary')
})

it('draws Cancel in a dialog footer as the same grey button it is anywhere else', async () => {
  act(() => root.render(
    <>
      <Button variant="secondary">Elsewhere</Button>
      <Dialog
        title="Save"
        onClose={() => {}}
        footer={
          <>
            <Button>Save</Button>
            <Button variant="secondary">Cancel</Button>
          </>
        }
      />
    </>,
  ))
  await applyUtilities(classesIn(document))
  const footer = document.querySelector('[data-slot="dialog-footer"]')!
  const buttons = [...footer.querySelectorAll('button')]
  // One act: the confirm carries the mark, and Cancel never does.
  expect(buttons.filter((one) => one.hasAttribute('data-filled')).map((one) => one.textContent)).toEqual(['Save'])
  // The footer changes nothing about the other: same ground, same ink.
  const look = (one: HTMLElement) => [getComputedStyle(one).backgroundColor, getComputedStyle(one).color]
  expect(filled(byText(footer, 'Cancel'))).toBe(true)
  expect(look(byText(footer, 'Cancel'))).toEqual(look(byText(container, 'Elsewhere')))
})

it.each([
  ['default', 'primary'],
  ['danger', 'danger'],
] as const)('draws a disabled %s act one way: its own hue dimmed toward the sheet, not half opacity', async (variant, token) => {
  act(() => root.render(<Button variant={variant} disabled>Act</Button>))
  const button = byText(container, 'Act')
  await applyUtilities(button.className.split(/\s+/))
  const style = getComputedStyle(button)
  // Not the shared half opacity, which made a slab of the ink…
  expect(['1', '100%']).toContain(style.opacity)
  // …but the variant's own fill and ink, dimmed toward the sheet.
  expect(style.backgroundColor).toContain(`--hd-btn-${token}-disabled-fill`)
  expect(style.color).toContain(`--hd-btn-${token}-disabled-foreground`)
  // Every other variant still dims the whole control.
  expect(buttonVariants({ variant: 'secondary' })).toContain('disabled:opacity-50')
})

it('leaves a lone Close its plate', async () => {
  act(() => root.render(
    <Dialog title="Record" onClose={() => {}} footer={<Button variant="secondary">Close</Button>} />,
  ))
  await applyUtilities(classesIn(document))
  const footer = document.querySelector('[data-slot="dialog-footer"]')!
  expect(filled(byText(footer, 'Close')), 'a lone Close keeps its fill').toBe(true)
})

/* The tokens those two lean on, resolved, in every face. */
const faces = (): Map<string, Map<string, string>> => {
  const out = new Map<string, Map<string, string>>()
  let face: Map<string, string> | null = null
  for (const line of snapshot.split('\n')) {
    if (line.startsWith('# ')) {
      face = new Map()
      out.set(line.slice(2).trim(), face)
      continue
    }
    const [name, value] = line.split(' = ')
    if (face && name && value) face.set(name.trim(), value.trim())
  }
  return out
}

const rgb = (value: string): [number, number, number] => {
  const parts = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value)
  if (!parts) throw new Error(`not a plain rgb(): ${value}`)
  return [Number(parts[1]), Number(parts[2]), Number(parts[3])]
}
const luminance = ([r, g, b]: [number, number, number]): number => {
  const channel = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

it('reads the filled red button at AA in every face', () => {
  const all = faces()
  expect(all.size).toBeGreaterThan(1)
  for (const [name, face] of all) {
    const fill = luminance(rgb(face.get('--hd-btn-danger-fill')!))
    const ink = luminance(rgb(face.get('--hd-btn-danger-foreground')!))
    const ratio = (Math.max(fill, ink) + 0.05) / (Math.min(fill, ink) + 0.05)
    expect(ratio, `${name}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
  }
})
