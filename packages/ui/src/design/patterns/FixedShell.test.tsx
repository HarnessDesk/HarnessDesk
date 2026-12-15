import { expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { FixedShell } from './FixedShell'
import css from './FixedShell.module.css?raw'

it('has an independent rail below the shared bar and a full-height pane', () => {
  const html = renderToStaticMarkup(<FixedShell viewportWidth={1440} left="Left" top="Bar" main="Main" rail="Cards" right="Tool" bottom={null}
    leftFloating={false} panelFloating={false} leftOpen rightOpen bottomOpen={false} railOpen railFloating={false} paneExpanded={false} />)
  expect(html).toContain('data-frame-region="rail"')
  expect(html).toContain('data-rail-open="true"')
  expect(css).toContain("'left top top right' 'left main rail right'")
})

it('names its regions as landmarks: navigation, one main, and complementary side regions (#2400)', () => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<FixedShell viewportWidth={1440} left="Left" top="Bar" main="Main" rail="Cards" right="Tool" bottom={null}
    leftFloating={false} panelFloating={false} leftOpen rightOpen bottomOpen={false} railOpen railFloating={false} paneExpanded={false} />)
  expect(host.querySelectorAll('main, [role="main"]')).toHaveLength(1)
  expect(host.querySelector('[role="main"]')?.getAttribute('data-frame-region')).toBe('main')
  expect(host.querySelector('[role="navigation"][aria-label="Sidebar"]')?.getAttribute('data-frame-region')).toBe('left')
  expect(host.querySelector('[role="complementary"][aria-label="Details"]')?.getAttribute('data-frame-region')).toBe('rail')
  expect(host.querySelector('[role="complementary"][aria-label="Side panel"]')?.getAttribute('data-frame-region')).toBe('right')
})

it('swaps the same region mounts and gives a floating rail the decided sheet geometry', () => {
  expect(css).toMatch(/data-pane-expanded='true'[\s\S]*grid-area:\s*right/)
  const html = renderToStaticMarkup(<FixedShell viewportWidth={720} left={null} top={null} main={null} rail="Cards" right={null} bottom={null} leftFloating panelFloating={false} leftOpen={false} rightOpen={false} bottomOpen={false} railOpen railFloating />)
  expect(html).toContain('rounded-(--hd-radius-matted)')
  expect(html).toContain('shadow-(--hd-shadow-raised)')
  expect(html).toContain('bg-(--hd-background)')
  expect(html).toContain('[&amp;_[data-slot=tool-scroll]]:bg-transparent')
  expect(css).toMatch(/data-panel-floats='true'[\s\S]*\.main[\s\S]*visibility:\s*hidden/)
})

it('contains a floating cards rail within the main grid area beside an open tool', () => {
  const floating = css.match(/\.shell\[data-rail-floats='true'\] \.rail \{([^}]+)\}/)?.[1]
  // Grid-area containment follows the live sidebar/panel drag projection.
  // At 1128px, the 256px sidebar and 380px Details leave a 492px main:
  // a sheet measured against the shell would cover the Details instead.
  expect(floating).toMatch(/grid-area:\s*main/)
  expect(floating).toMatch(/top:\s*var\(--hd-rail-inset\)/)
  expect(floating).toMatch(/bottom:\s*max\(var\(--hd-rail-inset\), var\(--hd-composer-clearance\)\)/)
  expect(floating).toMatch(/height:\s*fit-content/)
  expect(floating).toMatch(/max-height:\s*calc\(100% - var\(--hd-rail-inset\) - max\(var\(--hd-rail-inset\), var\(--hd-composer-clearance\)\)\)/)
  expect(floating).toMatch(/right:\s*var\(--hd-rail-inset\)/)
  expect(floating).toMatch(/width:\s*min\(var\(--frame-rail-width\), calc\(100% - var\(--hd-rail-inset\) \* 2\)\)/)
  expect(css).toMatch(/data-pane-expanded='true'\]\[data-rail-floats='true'\] \.rail \{ grid-area: right;/)
})

it('tells main how much of it a floating rail covers, and nothing when the rail stands beside it (round 26)', () => {
  const cover = css.match(/\.shell\[data-rail-open='true'\]\[data-rail-floats='true'\]\[data-pane-expanded='false'\] \.main \{([^}]+)\}/)?.[1]
  expect(cover).toContain('--frame-rail-cover: calc(var(--frame-rail-width) + var(--hd-rail-inset))')
})

it('lets the right seam\'s grab reach past the pane\'s rule rather than clipping its outer half (K12)', () => {
  // `.shell .right`, not `.right`: the panel's own overflow utility loads later and wins a tie.
  const right = css.match(/\n\.shell \.right \{([^}]+)\}/)?.[1] ?? ''
  expect(right).toMatch(/overflow:\s*clip/)
  expect(right).toMatch(/overflow-clip-margin:\s*var\(--hd-space-1\)/)
  // The seam sits on that rule, and its grab reaches a step either side of it.
  expect(css).toMatch(/\.right \[data-slot='panel-seam'\] \{[^}]*left:\s*calc\(-1 \* var\(--hd-border-width\)\)/)
})
