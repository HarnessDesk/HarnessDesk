import { useId, useState, type ReactNode } from 'react'
import { Button } from '../ui/button'
import { DisclosureChevron } from '../ui/disclosure-chevron'
import { Separator } from '../ui/separator'

/** A full-width disclosure between persistent actions and the list below. */
export const DisclosureDivider = ({ label, defaultOpen = false, children }: { label: string; defaultOpen?: boolean; children: ReactNode }) => {
  const [open, setOpen] = useState(defaultOpen)
  const panelId = useId()
  return <>
    {/* A disclosure is not a menu trigger: being open is its resting state, so it
        lights only on hover (`data-disclosure`, Button's ghost variant). */}
    <Button variant="ghost" size="xs" className="w-full" data-disclosure=""
      aria-label={label} aria-expanded={open} aria-controls={panelId}
      title={`${open ? 'Collapse' : 'Expand'} ${label.toLowerCase()}`} onClick={() => setOpen(value => !value)}>
      <Separator render={<span />} className="min-w-0 flex-1" />
      <DisclosureChevron placement="trailing" open={open} />
      <Separator render={<span />} className="min-w-0 flex-1" />
    </Button>
    <div id={panelId} hidden={!open}>{children}</div>
  </>
}
