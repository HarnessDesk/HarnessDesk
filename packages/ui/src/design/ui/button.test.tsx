import { compile } from 'tailwindcss'
import themeSheet from 'tailwindcss/theme.css?raw'
import utilitiesSheet from 'tailwindcss/utilities.css?raw'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import tokenSheet from '../foundation/tokens.css?raw'
import checkboxSource from './checkbox.tsx?raw'
import radioSource from './radio-group.tsx?raw'
import switchSource from './switch.tsx?raw'
import buttonSource from './button.tsx?raw'
import { cn } from '@/lib/utils'
import { Button, buttonEdge, buttonVariants } from './button'
import { CATALOG_ENTRIES } from '../catalog/manifest'

/**
 * One button implementation, with every visual decision sourced from the
 * shared component tokens.
 */

describe('the canonical button', () => {
  it('leaves the one focus ring to the platform rule', () => {
    const base = buttonVariants({})
    expect(base).not.toContain('outline-none')
    expect(base).not.toMatch(/focus-visible:(?:border|shadow)-/)
  })

  it('the shadcn Button draws every number from the component tokens', () => {
    const base = buttonVariants({})
    expect(base).toContain('h-(--hd-btn-h)')
    expect(base).toContain('p-(--hd-btn-padding)')
    expect(base).toContain('rounded-(--hd-btn-radius)')
    expect(base).toContain('font-(--hd-btn-weight)')
    /* The label size, which is the one number that had already drifted: this
       spelling carried Tailwind's `text-sm` (13px here) while Kit's `.btn`
       set `--hd-text` (14px), and nothing failed. */
    expect(base).toContain('text-(length:--hd-btn-text)')

    expect(buttonVariants({ size: 'sm' })).toContain('h-(--hd-btn-h-sm)')
    expect(buttonVariants({ size: 'sm' })).toContain('p-(--hd-btn-padding-sm)')
    /* The small rung steps its label down with its box. Keeping the default's
       label in a shorter box is exactly the proportion the ratio note in
       tokens.css exists to prevent, and it is what this app used to draw. */
    expect(buttonVariants({ size: 'sm' })).toContain('text-(length:--hd-btn-text-sm)')
    expect(buttonVariants({ size: 'icon' })).toContain('size-(--hd-btn-h)')

    const primary = buttonVariants({ variant: 'default' })
    expect(primary).toContain('bg-(--hd-btn-primary-fill)')
    expect(primary).toContain('text-(--hd-btn-primary-foreground)')
    expect(primary).toContain('hover:bg-(--hd-btn-primary-hover)')

    const outline = buttonVariants({ variant: 'outline' })
    expect(outline).toContain('border-(--hd-btn-border)')
    expect(outline.split(/\s+/)).toContain('text-(--hd-foreground)')

    const floating = buttonVariants({ variant: 'floating' })
    expect(floating).toContain('rounded-full')
    expect(floating).toContain('bg-(--hd-card)')
    expect(floating).toContain('var(--hd-shadow-raised)')
    expect(floating).toContain('var(--hd-border-strong)')

    /* The destructive button is the one both spellings used to draw
       differently — solid red here, soft danger-ink in Kit. It is soft in
       both now, from the same two names. */
    const danger = buttonVariants({ variant: 'destructive' })
    expect(danger).toContain('text-(--hd-btn-danger-ink)')
    expect(danger).toContain('hover:bg-(--hd-btn-danger-hover)')
  })

  it('never hard-codes a height the tokens are supposed to own', () => {
    /* `lg` is the one deliberate exception and says so in the source; every
       other size resolves through a token. This is the check that catches a
       fresh vendor pasting the registry's stock `h-8`/`h-7`/`size-8` back in. */
    for (const size of ['default', 'sm', 'icon', 'icon-sm'] as const) {
      expect(buttonVariants({ size }), `size=${size} stopped reading a token`).toMatch(
        /(h|size)-\(--hd-btn-h/,
      )
    }
  })

  it('draws the glyph its square asks for, unless the glyph names its own size', () => {
    /* One size of icon per square (28 and 32 draw 16, 24 draws 14), decided
       here and not by each screen: about sixty screens had passed their own
       and no two rows agreed. */
    for (const size of ['icon', 'icon-sm'] as const)
      expect(buttonVariants({ size })).toContain("[&_svg:not([class*='size-']):not([data-chevron])]:size-4")
    expect(buttonVariants({ size: 'icon-xs' })).toContain("[&_svg:not([class*='size-']):not([data-chevron])]:size-3.5")
  })

  it('pulls an edge by half of what the square is bigger than its own glyph', () => {
    const pull = (one: ReturnType<typeof buttonEdge>) => (one.style as Record<string, string>)['--edge-pull']
    expect(pull(buttonEdge('icon-sm', 'end'))).toBe('calc((var(--hd-btn-h-sm) - 16px) / -2)')
    expect(pull(buttonEdge('icon-xs', 'end'))).toBe('calc((var(--hd-icon-target) - 14px) / -2)')
    expect(pull(buttonEdge('icon-xs', 'end', 16))).toBe('calc((var(--hd-icon-target) - 16px) / -2)')
  })

  it('never changes the label weight for a chosen state', () => {
    for (const variant of ['row', 'navigation', 'choice'] as const) {
      const classes = buttonVariants({ variant })
      expect(classes).not.toMatch(/(?:data-\[(?:selected|active|current|open|on)\]|aria-checked):font-/)
    }
  })

  it('keeps an ordinary inline link at the body text size', () => {
    const link = renderToStaticMarkup(<Button variant="link" size="inline">Details</Button>)
    expect(link).toContain('text-(length:--hd-text)')
    expect(link).toMatch(/\sp-1\s/)
    expect(link).not.toContain('text-xs')
  })

  it('gives a content-sized link the inline hit area without changing other content buttons', () => {
    const link = renderToStaticMarkup(<Button variant="link" size="content">Start with a team…</Button>)
    expect(link).toContain('min-h-(--hd-target-min)')
    expect(link).toContain('py-(--hd-space-2)')
    expect(link).toContain('-my-(--hd-space-2)')
    const quiet = buttonVariants({ variant: 'quiet', size: 'content' })
    expect(quiet).not.toContain('-my-')
    expect(quiet).not.toContain('min-h-')
  })

  it('keeps every row and a wrapped consequence left aligned', () => {
    for (const variant of ['row', 'navigation', 'choice'] as const) {
      expect(buttonVariants({ variant })).toContain('text-left')
    }
  })

  /* The weight left, so the fill is now the only mark a chosen row has. Each
     state a caller uses to choose one must carry a fill, or that choice is
     drawn by nothing — the browser contract measures the fills themselves. */
  it('gives every state a caller chooses with a fill of its own', () => {
    const chosen = {
      row: ['data-[selected]', 'data-[current]', 'data-[on]', 'aria-checked'],
      navigation: ['data-[selected]', 'data-[current]'],
      choice: ['data-[selected]', 'data-[on]', 'aria-checked'],
    } as const
    for (const [variant, states] of Object.entries(chosen)) {
      const classes = buttonVariants({ variant: variant as keyof typeof chosen })
      for (const state of states) {
        expect(classes, `${variant} ${state} has no fill`).toContain(`${state}:bg-`)
      }
    }
  })

  it('keeps choice plates neutral across hover and selected states', () => {
    const choice = buttonVariants({ variant: 'choice' })
    expect(choice).toContain('hover:bg-(--hd-hover)')
    expect(choice).toContain('data-[selected]:bg-(--hd-active)')
    expect(choice).toContain('data-[on]:bg-(--hd-active)')
    expect(choice).toContain('aria-checked:bg-(--hd-active)')
    expect(choice).not.toContain('--hd-accent')
    expect(choice).not.toContain('--hd-ring')
  })

  /* A refused row's own dimming is a canonical Button concern (see
     NewSessionChoice.tsx's comment on its `.group` rule): `ghost` and
     `floating` already fade on `data-refused` for a runtime an attachment
     can't reach, so `choice` — the picker variant a refused Agent row also
     uses — must fade the same way rather than reading identically to a
     seatable row (#871). */
  it('fades a refused ghost or floating control as a whole', () => {
    for (const variant of ['ghost', 'floating'] as const) {
      expect(buttonVariants({ variant }), `${variant} does not fade data-refused`).toContain('data-[refused]:opacity-45')
    }
  })

  /*
   * `choice` cannot fade as a whole the way `ghost`/`floating` do: an Agent
   * choice carries its refusal reason in the same control, and a caller
   * measured the review-flagged version at ~1.9:1 in light mode — a reason
   * a person is refused specifically so they can read it has to clear body
   * text contrast, not merely exist. Only the lead glyph and the name fade;
   * the reason (never marked `data-role=row`, the name's own role) keeps
   * its ink.
   */
  it('fades a refused choice by its lead and name only, leaving its reason at full ink', () => {
    const choice = buttonVariants({ variant: 'choice' })
    expect(choice).not.toContain('data-[refused]:opacity-45')
    expect(choice).toContain('data-[refused]:[&_[data-slot=icon-tile]]:opacity-45')
    expect(choice).toContain('data-[refused]:[&_[data-role=row]]:opacity-45')
  })

  it('carries navigation ink into named text roles and owns arrange markers', () => {
    const navigation = buttonVariants({ variant: 'navigation' })
    expect(navigation).toContain('data-[active]:[&_[data-slot=text]]:text-')
    expect(navigation).toContain('data-[active]:[&_[data-role=meta]]:text-')
    expect(navigation).toContain('data-[insert=before]:shadow-')
    expect(navigation).toContain('data-[insert=after]:shadow-')
    expect(navigation).toContain('data-[dragging]:opacity-40')
    expect(navigation).toContain('[&_[data-chevron][data-open]]:rotate-90')
  })

  it('sizes a compact sidebar destination from the navigation type and target tokens', () => {
    const compact = buttonVariants({ size: 'sidebar-nav' })
    expect(compact).toContain('h-(--hd-btn-h-sm)')
    expect(compact).toContain('gap-(--hd-space-0-5)')
    expect(compact).toContain('p-0')
    expect(compact).toContain('text-(length:--hd-text-sm)')
  })

  it('provides an edge-aligned navigation plate with content inset and no border', () => {
    const edge = buttonVariants({ variant: 'row', size: 'navigation-edge' })
    expect(edge).toContain('min-h-(--hd-nav-h)')
    expect(edge).toContain('gap-(--hd-nav-gap)')
    expect(edge).toContain('px-(--hd-space-2-5)')
    expect(edge).toContain('border-0')
    expect(edge).toContain('text-(length:--hd-text-sm)')
  })

  it('keeps a compact icon label visible without redrawing the button at its caller', () => {
    const compact = buttonVariants({ size: 'icon-label' })
    expect(compact).toContain('h-(--hd-btn-h-sm)')
    expect(compact).toContain('gap-(--hd-space-1-5)')
    expect(compact).toContain('p-0')
    expect(compact).toContain('text-(length:--hd-text-xs)')
  })

  it('owns borderless and default-cursor row postures without a feature override', () => {
    const markup = renderToStaticMarkup(
      <Button variant="row" bordered={false} cursor="default">History row</Button>,
    )
    expect(markup).toContain('border-0')
    expect(markup).toContain('cursor-default')
    expect(markup).toContain('select-none')
  })

})

/**
 * Ink is for what you press; the accent is for what is yours.
 *
 * The split is one family in tokens.css (`--hd-solid`) and it is worth a test
 * because it is invisible in every diff that breaks it: pointing the button
 * back at `--hd-primary` looks like a one-word tidy-up and quietly puts the
 * brand blue back on every action in the app. What is pinned here is the
 * *wiring*, not the colour — the values move with the palette, the accent dial
 * and the theme, and that is the point.
 */
describe('the button is ink, not the brand', () => {
  it('the filled button reads the solid through its own component tokens', () => {
    expect(tokenSheet).toMatch(/--hd-btn-primary-fill:\s*var\(--hd-solid\)/)
    expect(tokenSheet).toMatch(/--hd-btn-primary-hover:\s*var\(--hd-solid-hover\)/)
    expect(tokenSheet).toMatch(/--hd-btn-primary-foreground:\s*var\(--hd-solid-foreground\)/)
  })

  it('leaves the accent to the things that identify rather than shout', () => {
    /* The brand is still the brand: the focus ring, the selected row, the ink
       a link is set in. A change that collapses these onto the solid takes the
       Accent dial away from the user. */
    expect(tokenSheet).toMatch(/--hd-ring:\s*var\(--hd-accent\)/)
    expect(tokenSheet).toMatch(/--hd-primary:\s*var\(--hd-accent\)/)
  })
})

/**
 * A control that is on says so in the accent.
 *
 * These three spent a release on the solid, filed with the button because a
 * switch is a thing you press. A switch is pressed in both states; what the
 * fill marks is that it is *on*, which is a state, and states are the accent's
 * half of the split. The visible cost was a black switch one row under the
 * Accent dial itself, on the page whose whole job is to show what the dial
 * does.
 *
 * Pinned because the wrong answer is the tidy-looking one: `--hd-solid` reads
 * as "the loud fill" and will attract this back if nothing objects.
 */
describe('the on-states use neutral ink', () => {
  it('the three of them read the neutral solid, and the knob reads its foreground', () => {
    expect(tokenSheet).toMatch(/--hd-toggle-on:\s*var\(--hd-solid\)/)
    /* Not a value of its own: `--hd-primary-foreground` is already solved per
       accent and per face — white where it carries, dark ink on green, orange
       and the lighter rose and mono dark faces. */
    expect(tokenSheet).toMatch(/--hd-toggle-knob-on:\s*var\(--hd-solid-foreground\)/)
  })

  it('reaches them through the toggle tokens, so a foundation swap carries', () => {
    for (const sheet of [switchSource, radioSource, checkboxSource]) {
      expect(sheet).toContain('--hd-toggle-on')
      expect(sheet).not.toContain('--hd-primary')
    }
  })
})


it('keeps the outline border stable on hover', () => {
  expect(/\boutline:\s*'([^']*)'/.exec(buttonSource)?.[1] ?? '').not.toMatch(/hover:border-/)
})

it('fills a swatch with the colour it offers and keeps it under the pointer', () => {
  const markup = renderToStaticMarkup(<Button variant="ghost" size="icon-circle" swatch="#e5484d" aria-label="Red" />)
  expect(markup).toContain('data-swatch')
  expect(markup).toContain('--swatch:#e5484d')
  expect(markup).toContain('bg-(--swatch)')
  expect(markup).toContain('hover:bg-(--swatch)')
  // Filled to its edge: the ring the chosen swatch wears sits outside it.
  expect(markup).toContain('bg-clip-border')

  const plain = renderToStaticMarkup(<Button variant="ghost" size="icon-circle" aria-label="Plain" />)
  expect(plain).not.toContain('data-swatch')
  expect(plain).not.toContain('--swatch')
})

/*
 * `edge` pulls an icon-sized button's glyph onto the row's inset by hanging
 * its bigger box past it, rather than adding a special-case margin at every
 * call site. Only the icon sizes carry the formula — a labelled button's own
 * padding already does this job.
 */
it('pulls an icon button\'s box past the inset so its glyph lands on it', () => {
  const end = renderToStaticMarkup(<Button variant="ghost" size="icon-sm" edge="end" aria-label="Dismiss" />)
  expect(end).toContain('me-(--edge-pull)')
  expect(end).toMatch(/--edge-pull:calc\(\(var\(--hd-btn-h-sm\) - 16px\) \/ -2\)/)

  const start = renderToStaticMarkup(<Button variant="ghost" size="icon" edge="start" aria-label="Back" />)
  expect(start).toContain('ms-(--edge-pull)')
  expect(start).toMatch(/--edge-pull:calc\(\(var\(--hd-btn-h\) - 16px\) \/ -2\)/)

  // A labelled button ignores `edge`: its own padding already puts its text
  // on the inset, and the icon-only formula has no size to key off.
  const labelled = renderToStaticMarkup(<Button variant="ghost" size="sm" edge="end">Dismiss</Button>)
  expect(labelled).not.toContain('--edge-pull')
})


it('gives the windowed table row the shared selected fill and divider without moving its pitch', () => {
  const classes = buttonVariants({ variant: 'row', size: 'log-row' })
  expect(classes).toContain('h-(--hd-table-row-h)')
  expect(classes).toContain('data-[selected]:bg-(--hd-selected)')
  expect(classes).toContain('border-b-(--hd-card-divider,var(--hd-border))')
})

it('catalogues only the log-row size for the windowed row pitch', () => {
  expect(buttonSource.includes("'table-row':")).toBe(false)
  const entry = CATALOG_ENTRIES.find(entry => entry.id === 'primitive.button')!
  expect(entry.sizes).toContain('log-row')
  expect(entry.sizes).toContain('icon-label')
  expect(entry.sizes).not.toContain('table-row')
})

it('marks the positioned row without intercepting its readings or duplicating hover and focus',()=>{
 const markup=renderToStaticMarkup(<Button stretched hoverFill={false} variant="row" size="content-min" bordered={false}>Open the Team</Button>)
 expect(markup).toContain('after:absolute after:inset-0')
 expect(markup).toContain('after:pointer-events-none')
 expect(markup).toContain('active:translate-none')
 expect(markup).toContain('hover:bg-transparent')
 expect(markup).toContain('data-focus-ring="inline"')
 expect(markup).toContain("in-[:root:not([data-focus-input=pointer])]:focus-visible:after:")
 expect(markup).toContain('min-h-(--hd-target-min)')
 expect(markup).toContain('<button')
 expect(markup).not.toContain(' stretched=')
 expect(renderToStaticMarkup(<Button stretched variant="row">Open</Button>)).toContain('hover:bg-transparent')
})

it('lets a wrapping button grow while preserving the default floor and padding',()=>{
  const wrapped=buttonVariants({size:'wrap'})
  expect(wrapped).toContain('h-auto')
  expect(wrapped).toContain('min-h-(--hd-btn-h)')
  expect(wrapped).toContain('p-(--hd-btn-padding)')
  expect(wrapped).toContain('whitespace-normal')
  expect(buttonVariants({size:'default'})).not.toContain('h-auto')
  expect(CATALOG_ENTRIES.find(entry=>entry.id==='primitive.button')?.sizes).toContain('wrap')
})

it('keeps a figure button text on its column edge with an inset hover plate', () => {
  const markup = renderToStaticMarkup(<Button size="content" edgePlate variant="ghost" bordered={false}>Turns</Button>)
  expect(markup).toContain('h-full w-full -mx-(--hd-space-2) px-(--hd-space-2)')
  expect(markup).toContain('items-start justify-start text-left whitespace-normal')
  const inline = renderToStaticMarkup(<Button size="content" edgePlate="inline" variant="ghost">10</Button>)
  expect(inline).toContain('-mx-(--hd-space-1) px-(--hd-space-1)')
  expect(inline).not.toContain('w-full')
  // The plate is a space wider than its label at each end: a label capped at the container's own width would lose those two spaces.
  const line = renderToStaticMarkup(<Button size="inline" edgePlate="line" variant="ghost">Alpha</Button>)
  expect(line).toContain('max-w-[calc(100%+2*var(--hd-space-1))]')
})

it('allows a labelled Back button to align its text while preserving its target', () => {
  const html = renderToStaticMarkup(<Button variant="ghost" size="sm" textEdge="start">Back</Button>)
  expect(html).toContain('data-text-edge="start"')
  expect(html).toContain('ms-[calc(-1*(var(--hd-btn-padding-inline-sm)+1px))]')
})

it('keeps row insets when the plate is aligned or nested', () => {
  const aligned = renderToStaticMarkup(<Button variant="row" size="row" textEdge="start">Work</Button>)
  expect(aligned).toContain('-ms-(--hd-nav-inset)')
  expect(aligned).toContain('px-(--hd-nav-inset)')
  const nested = buttonVariants({ variant: 'row', size: 'row' })
  expect(nested).toContain('data-[indent]:ms-(--hd-space-4)')
  expect(nested).toContain('data-[indent]:max-w-[calc(100%-var(--hd-space-4))]')
  expect(buttonVariants({ variant: 'quiet', size: 'content-min' })).toContain('px-(--hd-space-2)')
})

/*
 * The command palette moves its highlight with a moving pointer, so a hover
 * fill of the row's own only lit the row a parked pointer rested on: two
 * rows lit, one of them Enter's (mara-42). Read from the compiled utility,
 * not the class string, so a variant Tailwind does not know fails here.
 */
it('gives a row that follows its list’s highlight no hover fill of its own, except the highlight itself', async () => {
  const row = buttonVariants({ variant: 'row' }).split(/\s+/)
  const quiet = row.find(name => name.startsWith('data-[follows-highlight]:'))
  expect(quiet).toBeDefined()
  const compiler = await compile([themeSheet, utilitiesSheet].join('\n'), { base: '/' })
  const css = compiler.build([quiet!])
  expect(css).toMatch(/\[data-follows-highlight\][^{]*:not\(\*?\[data-active\]\)[^{]*:hover[^{]*\{[^}]*background-color: transparent/s)
})

it('paints a filled button to the edge of its box, so it is as tall as the bordered one beside it', () => {
  for (const variant of ['default', 'danger', 'secondary'] as const) {
    const classes = cn(buttonVariants({ variant })).split(' ')
    expect(classes, variant).toContain('bg-clip-border')
    expect(classes, variant).not.toContain('bg-clip-padding')
  }
  // Under a border that is drawn, the ground stops inside it.
  expect(cn(buttonVariants({ variant: 'outline' })).split(' ')).toContain('bg-clip-padding')
})
