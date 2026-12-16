import type * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'
import { selectAllOnKey } from './select-all'

/*
 * Vendored from shadcn/ui (input); height from the app's measure token.
 *
 * Focus colours the border for pointer and keyboard use, without an offset
 * ring. The caret and the border locate the field; its normal elevation stays.
 *
 * The elevation is a token rather than a constant, because it is a taste
 * question the Interface setting owns: `--hd-input-shadow` is nothing under
 * Desk and the smallest rung under Studio, where a transparent field with a
 * hairline on a white page is a rectangle drawn on paper.
 */

const inputVariants = cva(
  'placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground flex w-full min-w-0 rounded-md border px-2.5 py-0 text-base transition-[color,box-shadow] outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 shadow-(--hd-input-shadow) focus:border-(--hd-ring) focus-visible:outline-none file:text-foreground file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium aria-invalid:border-destructive',
  {
    variants: {
      variant: {
        default: 'border-input bg-transparent dark:bg-input/30',
        quiet: 'border-transparent bg-transparent hover:bg-(--hd-hover) focus-visible:bg-(--hd-card)',
        bare: 'border-0 bg-transparent shadow-none text-(--hd-foreground)',
        filled: 'border-(--hd-border) bg-(--hd-muted)',
        chrome: 'border-(--hd-border) bg-(--hd-card-raised)',
        code: 'border-(--hd-border-strong) bg-(--hd-card) font-mono tracking-wide',
      },
      measure: {
        auto: '',
        name: 'w-(--hd-field-name-width) max-w-full',
        path: 'w-(--hd-field-path-width) max-w-full',
      },
      size: {
        default: 'h-(--hd-field-h)',
        compact: 'h-6 px-1.5 data-[icon=leading]:pl-6',
        bare: 'h-7 px-0',
        // An input standing in for a navigation row (an inline rename): the
        // row's own box — its floor, its block padding and its type step. A
        // row taller than one line (a second line, a chip) is held by its
        // caller, which knows the height the row had.
        row: 'h-auto min-h-(--hd-nav-h) px-1.5 py-1 text-(length:--hd-text-sm) leading-(--hd-line-sm)',
      },
    },
    defaultVariants: { variant: 'default', size: 'default', measure: 'auto' },
  },
)

type InputVariants = VariantProps<typeof inputVariants>
type InputProps = Omit<React.ComponentProps<'input'>, 'size'> & {
  variant?: NonNullable<InputVariants['variant']>
  controlSize?: NonNullable<InputVariants['size']>
  measure?: NonNullable<InputVariants['measure']>
}

const Input = ({ className, type, hidden, variant = 'default', controlSize = 'default', measure = 'auto', onKeyDown, ...props }: InputProps) => (
  <input
    type={type ?? 'text'}
    hidden={hidden}
    data-slot="input"
    data-variant={variant}
    data-size={controlSize}
    spellCheck={false}
    className={cn(inputVariants({ variant, size: controlSize, measure }), hidden && 'hidden', className)}
    {...props}
    onKeyDown={selectAllOnKey(onKeyDown)}
  />
)

export { Input, inputVariants, type InputProps }
