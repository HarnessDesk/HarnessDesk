import { describe, expect, it } from 'vitest'

import { terminalAppearance } from './terminal'

describe('terminalAppearance', () => {
  it('translates the resolved foundation into xterm options', () => {
    document.body.style.setProperty('--hd-font-code', 'Probe Mono')
    document.body.style.setProperty('--hd-surface-fill', 'rgb(1, 2, 3)')
    document.body.style.setProperty('--hd-foreground', 'rgb(4, 5, 6)')
    document.body.style.setProperty('--hd-accent', 'rgb(7, 8, 9)')
    document.body.style.setProperty('--hd-accent-dim', 'rgba(7, 8, 9, 0.2)')

    expect(terminalAppearance()).toEqual({
      fontFamily: 'Probe Mono, Menlo, monospace',
      theme: {
        background: 'rgb(1, 2, 3)',
        foreground: 'rgb(4, 5, 6)',
        cursor: 'rgb(7, 8, 9)',
        selectionBackground: 'rgba(7, 8, 9, 0.2)',
      },
      find: expect.any(Object),
    })

    document.body.removeAttribute('style')
  })
})

describe('terminalAppearance().find', () => {
  it('flattens the warning tokens onto the terminal ground as #RRGGBB', () => {
    document.body.style.setProperty('--hd-surface-fill', '#000000')
    document.body.style.setProperty('--hd-warning', 'rgb(200, 100, 0)')

    expect(terminalAppearance().find).toEqual({
      matchBackground: '#2c1600',
      matchOverviewRuler: '#2c1600',
      activeMatchBackground: '#643200',
      activeMatchBorder: '#c86400',
      activeMatchColorOverviewRuler: '#c86400',
    })

    document.body.removeAttribute('style')
  })

  it('every colour is one xterm accepts, whatever the theme', () => {
    document.body.style.setProperty('--hd-surface-fill', 'rgba(255, 255, 255, 1)')
    document.body.style.setProperty('--hd-warning', '#f0a51b')
    for (const color of Object.values(terminalAppearance().find)) expect(color).toMatch(/^#[0-9a-f]{6}$/)
    document.body.removeAttribute('style')
  })
})
