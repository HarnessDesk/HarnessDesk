import type * as React from 'react'

import { cn } from '@/lib/utils'

/**
 * The empty state belonging to a conversation pane. It fills the pane by
 * default; `height="content"` keeps a following notice beside its words.
 * Direct paragraphs keep the conversation's compact copy measure and carry
 * no browser paragraph margin; screens supply words rather than layout.
 *
 * `row` is the one other shape this pane needs: a spinner beside its word
 * reads left to right, not stacked, while everything else here — a title
 * over a sentence over a choice — is a column. Same padding either way, so
 * a reader moving between "signed out" and "loading" is in the same box.
 */
const ConversationEmptyState = ({
  className,
  row,
  height = 'pane',
  placement = 'center',
  ...props
}: React.ComponentProps<'div'> & { row?: boolean; height?: 'pane' | 'content'; placement?: 'center' | 'start' }) => (
  <div
    data-slot="conversation-empty-state"
    data-direction={row ? 'row' : 'column'}
    data-height={height}
    className={cn(
      'flex w-full items-center p-10 text-center text-(--hd-muted-foreground) [&>p]:m-0 [&>p]:max-w-md',
      placement === 'start' ? 'justify-start pb-[calc(var(--composer-h,0px)+var(--hd-space-10))]' : 'justify-center',
      height === 'pane' && (placement === 'start' ? 'min-h-full' : 'h-full'),
      row ? 'flex-row gap-2' : 'flex-col gap-2.5',
      className,
    )}
    {...props}
  />
)

/**
 * A line that may arrive after the empty state is drawn. It takes no height
 * of its own — it hangs in the pane's bottom padding — so the words above it
 * stay where they were drawn. Place it as the empty state's last child.
 */
const ConversationEmptyAside = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div data-slot="conversation-empty-aside" className="relative -mt-2.5 h-0 w-full">
    <div className={cn('absolute inset-x-0 top-2.5 flex flex-col items-center gap-2 [&>[data-slot=inline-parts]]:justify-center', className)} {...props} />
  </div>
)

/**
 * One block of a longer empty state — a welcome's title over its pitch, its
 * list of runtimes, its examples — held at the copy measure so a list and the
 * sentences around it share one edge. `tight` keeps a title with its sentence;
 * `loose` separates the blocks themselves. `align="start"` is for a list:
 * rows read from the left even in a centred pane.
 */
const ConversationEmptySection = ({
  className,
  spacing = 'tight',
  align = 'center',
  ...props
}: React.ComponentProps<'div'> & { spacing?: 'tight' | 'loose'; align?: 'center' | 'start' }) => (
  <div
    data-slot="conversation-empty-section"
    className={cn(
      'flex w-full max-w-md flex-col [&>p]:m-0',
      spacing === 'tight' ? 'gap-2' : 'gap-4',
      align === 'center' ? 'items-center text-center [&>p]:text-balance [&>[data-slot=inline-parts]]:justify-center' : 'items-stretch text-left',
      className,
    )}
    {...props}
  />
)

export { ConversationEmptyState, ConversationEmptyAside, ConversationEmptySection }
