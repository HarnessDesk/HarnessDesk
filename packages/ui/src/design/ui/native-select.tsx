import type * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { CaretIcon } from '@/components/Icons'
import { cn } from '@/lib/utils'

/*
 * A real <select>, dressed as the shadcn trigger.
 *
 * Not upstream shadcn, and deliberately so: a custom Select is a fine menu
 * and a poor citizen of tests and forms — jsdom cannot open it, and a
 * change event means nothing to it. Where the picker is plumbing rather
 * than presentation (the Team composer's recipient, a settings filter), the
 * platform's own element does everything needed; this only makes it look
 * like it belongs beside the other controls.
 */
const nativeSelectVariants = cva(
  'w-full appearance-none rounded-md border bg-transparent pr-7 pl-2.5 text-sm transition-colors outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30',
  {
    variants: {
      variant: {
        default: 'border-input',
        filled: 'border-(--hd-border) bg-(--hd-muted)',
      },
      size: {
        default: 'h-(--hd-field-h)',
        compact: 'h-6',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

type NativeSelectVariants = VariantProps<typeof nativeSelectVariants>
type NativeSelectProps = React.ComponentProps<'select'> & {
  variant?: NonNullable<NativeSelectVariants['variant']>
  controlSize?: NonNullable<NativeSelectVariants['size']>
  width?: 'settings'
}

const NativeSelect = ({
  className,
  children,
  variant = 'default',
  controlSize = 'default',
  width,
  ...props
}: NativeSelectProps) => (
  <span data-slot="native-select" className={cn('relative inline-flex min-w-0 max-w-full', width === 'settings' && 'w-[calc(var(--hd-space-16)*3)]', className)}>
    <select
      data-slot="native-select-control"
      className={nativeSelectVariants({ variant, size: controlSize })}
      {...props}
    >
      {children}
    </select>
    <span
      aria-hidden="true"
      className="text-muted-foreground pointer-events-none absolute inset-y-0 right-2 flex items-center"
    >
      <CaretIcon size={13} />
    </span>
  </span>
)

export { NativeSelect, nativeSelectVariants, type NativeSelectProps }
