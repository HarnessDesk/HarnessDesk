import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox'
import { useId } from 'react'
import type * as React from 'react'

import { CheckIcon } from '@/components/Icons'
import { cn } from '@/lib/utils'

/*
 * Vendored from shadcn/ui (checkbox); façade icon, ring utilities dropped.
 *
 * Checked is the accent — the same mark an on switch and a chosen radio wear,
 * see `--hd-toggle-on` — so the three controls that answer "is this on" answer
 * it in one colour, and the Accent dial reaches all three. It is spelled with
 * the toggle tokens rather than Tailwind's `bg-primary` so that stays true
 * through a foundation swap.
 *
 * `label` is the box with the words it answers for: one `<label>`, so the
 * words are part of the target and name the box, the box first and the words
 * a small step after it on the box's centre line. A list of agents to install
 * for, the cards a job waits on, the items of an import — each drew that pair
 * for itself, at its own gap. With a `label`, the part is the label, and
 * `className` places the whole of it; the words bring their own text role.
 *
 * `hint` is what the choice covers, on the line under its words, in the step
 * `ChoiceList` sets an answer's description in. The box keeps to the words'
 * line, and the hint is read out as the box's description, not its name.
 */

type CheckboxProps = Omit<React.ComponentProps<typeof CheckboxPrimitive.Root>, 'checked' | 'defaultChecked'> & {
  checked?: boolean | 'indeterminate'
  defaultChecked?: boolean | 'indeterminate'
  /** The words the box answers for, drawn after it inside one `<label>`. */
  label?: React.ReactNode
  /** One line under `label`: what choosing it covers. */
  hint?: React.ReactNode
}

const Checkbox = ({ className, checked, defaultChecked, label, hint, ...props }: CheckboxProps) => {
  const id = useId()
  const explained = label != null && hint != null
  const box = (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'peer border-(--hd-border-heavy) dark:bg-input/30 data-checked:bg-(--hd-toggle-on) data-checked:text-(--hd-toggle-knob-on) data-checked:border-(--hd-toggle-on) size-4 shrink-0 rounded-(--hd-radius-xs) border transition-colors outline-none data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-destructive',
        label == null && className,
        explained && 'mt-0.5',
      )}
      {...(explained ? { 'aria-labelledby': `${id}-label`, 'aria-describedby': `${id}-hint` } : {})}
      checked={checked === 'indeterminate' ? false : checked}
      defaultChecked={defaultChecked === 'indeterminate' ? false : defaultChecked}
      indeterminate={checked === 'indeterminate' || defaultChecked === 'indeterminate'}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-items-center text-current transition-none"
      >
        <CheckIcon size={12} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
  if (label == null) return box
  if (explained) return (
    <label data-slot="checkbox-label" className={cn('flex min-w-0 items-start gap-2', className)}>
      {box}
      <span className="flex min-w-0 flex-col">
        <span id={`${id}-label`} className="text-sm text-(--hd-foreground)">{label}</span>
        <span id={`${id}-hint`} data-slot="checkbox-hint" className="text-xs text-(--hd-secondary-foreground)">{hint}</span>
      </span>
    </label>
  )
  return (
    <label data-slot="checkbox-label" className={cn('inline-flex min-w-0 items-center gap-2', className)}>
      {box}
      {label}
    </label>
  )
}

export { Checkbox, type CheckboxProps }
