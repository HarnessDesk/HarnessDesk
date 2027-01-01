import { Tabs as TabsPrimitive } from '@base-ui/react/tabs'
import { cva, type VariantProps } from 'class-variance-authority'
import type * as React from 'react'

import { cn } from '@/lib/utils'
import { switcherTrack, switcherItem } from './switcher'

/**
 * Vendored from shadcn/ui — the **Base UI** tabs, not the Radix ones.
 *
 * The registry ships three builds of this component and they are not
 * interchangeable: parts are named differently (`Tab`/`Panel`, not
 * `Trigger`/`Content`), and the selected state arrives as `data-active`
 * rather than `data-[state=active]`. A file half-migrated between them
 * compiles and renders an unstyled tab, so the import at the top of this file
 * is the thing to read first.
 *
 * Two reasons this build is the one the app is on, beyond the user's choice:
 *
 *   `variant="line"` exists.   The desk's own tab strips — the browser's, the
 *                              terminal's, the review pane's — were all
 *                              underline tabs hand-rolled three times over.
 *                              The Radix build has no such variant, which is
 *                              most of why they were hand-rolled.
 *   Vertical is a prop.        `orientation="vertical"` moves the indicator to
 *                              the inline edge and turns the list into a
 *                              column, rather than being a second component.
 *
 * The local departures every file in this folder shares (see index.ts) apply:
 * heights come from `--hd-` measure tokens, and the ring utilities are dropped
 * because app.css already draws the desk's one `:focus-visible` outline.
 */

const Tabs = ({
  className,
  orientation = 'horizontal',
  scrollable = false,
  trailing,
  children,
  ...props
}: TabsPrimitive.Root.Props & { scrollable?: boolean; trailing?: React.ReactNode }) => (
  <TabsPrimitive.Root
    data-slot="tabs"
    orientation={orientation}
    {...(scrollable ? { 'data-scrollable': '' } : {})}
    /*
     * `group/tabs` is how the list and the tabs below read the orientation
     * without being told it a second time — the root is the only place it is
     * declared.
     *
     * The selector is `data-[orientation=…]`, and that is a deliberate
     * departure from the snippet the registry publishes, which writes
     * `data-horizontal:`. Base UI 1.7 emits `data-orientation="horizontal"`
     * and no `data-horizontal` attribute at all, so the published class never
     * matches: the root stays `flex-row`, and a horizontal tab strip renders
     * beside its panel instead of above it. Verified against the live DOM
     * rather than the docs — `data-active` on the tab is real, this one was
     * not. Re-check it if these are ever re-vendored.
     */
    className={cn(
      'group/tabs flex gap-2 data-[orientation=horizontal]:flex-col',
      scrollable && '@container/tabs min-w-0 overflow-x-auto',
      trailing != null && 'items-center data-[orientation=horizontal]:flex-row',
      className,
    )}
    {...props}
  >
    {children}
    {trailing != null && <div data-slot="tabs-trailing" className="shrink-0 whitespace-nowrap">{trailing}</div>}
  </TabsPrimitive.Root>
)

const tabsListVariants = cva(
  'group/tabs-list inline-flex w-fit items-center justify-center group-data-[scrollable]/tabs:shrink-0 text-(--hd-muted-foreground) group-data-[orientation=vertical]/tabs:h-fit group-data-[orientation=vertical]/tabs:flex-col',
  {
    variants: {
      variant: {
        /* The enclosed control: a filled track with the active tab lifted out
           of it. Reads as one object, so it belongs where it sits *beside*
           things — a card header, a toolbar. */
        default: switcherTrack,
        line: 'gap-1 rounded-none bg-transparent group-data-[orientation=horizontal]/tabs:h-(--hd-tabs-h)',
        /* Page sections: no track, an indicator under the active tab. Belongs
           where the tabs sit *above* what they switch — a pane, a page — and
           the rule under them is shared with the content's own top edge. */
        section: 'min-w-full justify-start gap-1 rounded-none bg-transparent border-b border-(--hd-border) px-[calc(var(--hd-space-6)-var(--hd-space-2)-var(--hd-border-width))] group-data-[orientation=horizontal]/tabs:h-(--hd-bar-h)',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

/**
 * `scrollable`: a strip that may not fit scrolls sideways rather than
 * squeezing its tabs. A scrolling box clips everything at its edge, the
 * keyboard's ring drawn around a tab with it, so a focused tab in such a
 * strip showed only one or two upright ends of its ring (mara-55); its tabs
 * draw the ring inside themselves instead.
 */
const TabsList = ({
  className,
  variant = 'default',
  contentInset,
  scrollable = false,
  wrap = false,
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants> & { contentInset?: 'reading'; scrollable?: boolean; wrap?: boolean }) => (
  <TabsPrimitive.List
    data-slot="tabs-list"
    data-variant={variant}
    {...(scrollable ? { 'data-scrollable': '' } : {})}
    className={cn(tabsListVariants({ variant }),
      scrollable && 'max-w-full overflow-x-auto',
      wrap && 'h-auto max-w-full flex-wrap justify-start group-data-[orientation=horizontal]/tabs:h-auto [&>[role=tab]]:min-h-(--hd-tabs-h) [&>[role=tab]]:px-(--hd-space-2)',
      contentInset === 'reading' && 'pl-[calc(var(--hd-space-6)+var(--hd-table-edge)-var(--hd-space-2))]', className)}
    {...props}
  />
)

/** An icon tab retains its full label's measure so a toolbar can test fit without toggling its layout. */
const TabsTrigger = ({ className, icon, iconOnly = false, count, children, ...props }: TabsPrimitive.Tab.Props & {
  icon?: React.ReactNode
  iconOnly?: boolean
  count?: React.ReactNode
}) => (
  <TabsPrimitive.Tab
    data-slot="tabs-trigger"
    {...(icon ? { 'data-icon-only': String(iconOnly) } : {})}
    className={cn(
      'relative inline-flex items-center justify-center gap-1.5 rounded-(--hd-radius-sm) border border-transparent px-(--hd-tabs-inset) text-sm font-medium whitespace-nowrap outline-none',
      /* No colour transition: which tab is selected changes in the frame the
         click lands. A fade runs on the main thread, so while the view it
         opened was still drawing, the old tab stayed lit over the new view's
         content — the strip said Overview above Spend. */
      'text-(--hd-muted-foreground) hover:text-(--hd-foreground)',
      // Section strips scroll: keep the keyboard outline inside the tab.
      'group-data-[variant=section]/tabs-list:focus-visible:outline-offset-[calc(-1*var(--hd-ring-width))]',
      // So do strips that scroll: their edge would cut the ring (mara-55).
      'group-data-[scrollable]/tabs-list:focus-visible:outline-offset-[calc(-1*var(--hd-ring-width))] group-data-[scrollable]/tabs:focus-visible:outline-offset-[calc(-1*var(--hd-ring-width))]',
      'disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50',
      '[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4',
      'group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:justify-start',
      'group-data-[orientation=horizontal]/tabs:h-full',
      /* Line: no fill at all, so the indicator is the only signal. */
      'group-[:is([data-variant=line],[data-variant=section])]/tabs-list:data-active:bg-transparent group-[:is([data-variant=line],[data-variant=section])]/tabs-list:data-active:text-(--hd-foreground)',
      /* The indicator, drawn as an ::after so it costs no layout and cannot
         shift the row when it appears. The line and section variants reveal it. */
      'after:absolute after:bg-(--hd-foreground) after:opacity-0',
      'group-data-[orientation=horizontal]/tabs:after:inset-x-0 group-data-[orientation=horizontal]/tabs:after:-bottom-px group-data-[orientation=horizontal]/tabs:after:h-0.5',
      'group-data-[orientation=vertical]/tabs:after:inset-y-0 group-data-[orientation=vertical]/tabs:after:-right-px group-data-[orientation=vertical]/tabs:after:w-0.5',
      'group-[:is([data-variant=line],[data-variant=section])]/tabs-list:data-active:after:opacity-100',
      icon && 'shrink-0 px-0 focus-visible:outline-offset-[calc(-1*var(--hd-ring-width))]',
      iconOnly && 'w-(--hd-control-h)',
      switcherItem,
      className,
    )}
    {...props}
  >
    {icon ? <>
      <span data-slot="tabs-label" aria-hidden={iconOnly || undefined} className={cn('inline-flex w-max items-center gap-1.5 px-(--hd-tabs-inset)', iconOnly && 'invisible absolute pointer-events-none')}>
        {children}{count !== undefined && <span className="text-xs font-normal text-(--hd-muted-foreground)">{count}</span>}
      </span>
      {iconOnly && <span aria-hidden="true" className="inline-flex items-center justify-center">
        {icon}
        {count !== undefined && <span data-slot="tabs-count" className="absolute top-0 right-0 min-w-(--hd-space-3) rounded-(--hd-radius-full) bg-(--hd-muted-foreground) px-(--hd-space-0-5) text-xs leading-none text-(--hd-background)">{count}</span>}
      </span>}
    </> : <>{children}{count !== undefined && <span data-slot="switcher-count">{count}</span>}</>}
  </TabsPrimitive.Tab>
)

const TabsContent = ({ className, ...props }: TabsPrimitive.Panel.Props) => (
  <TabsPrimitive.Panel
    data-slot="tabs-content"
    className={cn('min-w-0 flex-1 outline-none', className)}
    {...props}
  />
)

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
