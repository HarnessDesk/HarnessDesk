import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { MenuPresentation, MenuRowContent, MenuListboxOption, menuRowAttributes } from './menu-row'
import { CopyIcon } from '../../components/Icons'
import popupCss from './popup.css?raw'

test('a whole level suppresses optional leading icons', () => {
  const html = renderToStaticMarkup(<MenuPresentation icons="none"><MenuRowContent label="Open" icon={<CopyIcon size={16} />} /><MenuRowContent label="Keep" /></MenuPresentation>)
  expect(html).not.toContain('data-menu-icon')
  expect(html).not.toContain('<svg')
})
test('an icon level renders the icon slot and one trailing slot', () => {
  const html = renderToStaticMarkup(<MenuPresentation icons="all"><MenuRowContent label="Open" icon={<CopyIcon size={16} />} trailing="⌘O" hint="The files stay as they are." /></MenuPresentation>)
  expect(html.match(/data-menu-icon/g)).toHaveLength(1)
  expect(html.match(/data-menu-trailing/g)).toHaveLength(1)
  expect(html).toContain('data-menu-hint')
  expect(menuRowAttributes({ label: 'Open', hint: 'The files stay as they are.' })['data-has-hint']).toBe('')
})
test('an icon level rejects an unfilled icon slot', () => {
  expect(() => renderToStaticMarkup(<MenuPresentation icons="all"><MenuRowContent label="Open" /></MenuPresentation>)).toThrow('Every row in an icon menu needs an icon')
})

test('the listbox adapter keeps option semantics and canonical content without Button styling', () => {
  const html = renderToStaticMarkup(<MenuPresentation icons="none"><MenuListboxOption data={{ label: 'Restore conversation', hint: 'Restore it before sending.', trailing: <CopyIcon size={16} /> }} disabled aria-selected={false} /></MenuPresentation>)
  expect(html).toContain('role="option"')
  expect(html).toContain('data-menu-row=""')
  expect(html).toContain('data-menu-label="">Restore conversation')
  expect(html).toContain('data-menu-hint="">Restore it before sending.')
  expect(html).toContain('disabled=""')
  const box = document.createElement('div')
  box.innerHTML = html
  expect(box.querySelector('button')?.hasAttribute('class')).toBe(false)
})

test('a disabled popup row gives its icon and trailing content the disabled ink and draws its reason no louder than its label', () => {
  const style = document.createElement('style')
  style.textContent = `
    :root {
      --hd-disabled-foreground: rgb(123, 123, 123);
      --hd-foreground: rgb(20, 20, 20);
      --hd-secondary-foreground: rgb(40, 40, 40);
      --hd-muted-foreground: rgb(60, 60, 60);
    }
    ${popupCss}
  `
  document.head.append(style)

  const rowHtml = renderToStaticMarkup(
    <MenuPresentation icons="all">
      <MenuListboxOption
        data={{ label: 'Restore conversation', icon: <CopyIcon size={16} />, hint: 'Restore it before sending.', trailing: 'Unavailable' }}
        disabled
      />
    </MenuPresentation>,
  )
  const box = document.createElement('div')
  box.innerHTML = rowHtml
  document.body.append(box)
  const row = box.querySelector('[data-menu-row]')!
  const ink = (token: string) => {
    const probe = document.createElement('span')
    probe.style.color = `var(${token})`
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }

  const disabled = ink('--hd-disabled-foreground')
  expect({
    label: getComputedStyle(row.querySelector('[data-menu-label]')!).color,
    icon: getComputedStyle(row.querySelector('[data-menu-icon]')!).color,
    trailing: getComputedStyle(row.querySelector('[data-menu-trailing]')!).color,
  }).toEqual({ label: disabled, icon: disabled, trailing: disabled })
  // The reason is never louder than the label it explains.
  expect(getComputedStyle(row.querySelector('[data-menu-hint]')!).color).toBe(disabled)

  box.remove()
  style.remove()
})

test('a long trailing value is capped and ends in an ellipsis instead of running over its label', () => {
  const style = document.createElement('style')
  style.textContent = popupCss
  document.head.append(style)
  const box = document.createElement('div')
  box.innerHTML = renderToStaticMarkup(<MenuPresentation icons="none"><MenuRowContent label="This worktree" trailing={<span data-menu-value="">harnessdesk/session-5a087ee8-af72-4fa5</span>} /></MenuPresentation>)
  document.body.append(box)
  const trailing = getComputedStyle(box.querySelector('[data-menu-trailing]')!)
  expect(trailing.maxWidth).toBe('var(--hd-menu-value-max)')
  const value = getComputedStyle(box.querySelector('[data-menu-value]')!)
  expect(value.minWidth).toBe('0px')
  expect(value.overflow).toBe('hidden')
  expect(value.textOverflow).toBe('ellipsis')
  box.remove()
  style.remove()
})
