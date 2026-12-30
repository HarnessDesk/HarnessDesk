import { useLayoutEffect, useRef, useState } from 'react'

import { cutName } from '../../lib/name-cut'

/**
 * One line of a name, cut between its words when the row is too narrow.
 *
 * `differsAt` is where the name stops being like another in its list
 * (`whereNamesDiffer`); a cut that would hide the difference leaves out words
 * between the beginning and it. The text stays the whole name: the cut is only drawn
 * over it, so a search of the page, a copy and a screen reader have all of it.
 */
const NameTruncate = ({ children, differsAt = 0 }: { readonly children: string; readonly differsAt?: number }) => {
  const line = useRef<HTMLSpanElement>(null)
  const ruler = useRef<HTMLSpanElement>(null)
  const [cut, setCut] = useState<{ readonly name: string; readonly differsAt: number; readonly drawn: string }>()
  useLayoutEffect(() => {
    const node = line.current, probe = ruler.current
    if (!node || !probe) return
    let live = true
    const measure = () => {
      const width = live ? node.getBoundingClientRect().width : 0
      if (width <= 0) return
      const drawn = cutName(children, width, text => {
        probe.textContent = text
        return probe.getBoundingClientRect().width
      }, differsAt)
      probe.textContent = ''
      setCut(current => current?.drawn === drawn && current.name === children && current.differsAt === differsAt ? current : { name: children, differsAt, drawn })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(node)
    void document.fonts?.ready.then(measure)
    return () => { live = false; observer?.disconnect() }
  }, [children, differsAt])
  const drawn = cut?.name === children && cut.differsAt === differsAt && cut.drawn !== children ? cut.drawn : undefined
  // The name's own direction puts the ellipsis at its end; every row still starts where the list does.
  return <span ref={line} dir="auto" data-slot="name-truncate" data-cut={drawn}
    className="relative block min-w-0 truncate text-left data-cut:text-clip data-cut:[-webkit-text-fill-color:transparent] data-cut:after:absolute data-cut:after:inset-0 data-cut:after:content-[attr(data-cut)] data-cut:after:[-webkit-text-fill-color:currentcolor]">
    {children}
    <span ref={ruler} aria-hidden="true" data-part="ruler" className="pointer-events-none invisible absolute left-0 w-max whitespace-pre" />
  </span>
}

export { NameTruncate }
