import { useCallback, useEffect, useRef, useState } from 'react'

import { Button, LeftColumnEmpty } from '../design'
import type { ProjectGroup } from '../lib/projects'
import { useSnapshot, useStore } from '../state/context'

/**
 * The line of a project with nothing in the list. Its conversations may all be in the archive, and then it says how many
 * are, with the way there. Nothing is said until the archive has been read, nor when it could not be: "none yet" would be
 * a guess.
 */
export const EmptyProject = ({ group }: { readonly group: ProjectGroup }) => {
  const store = useStore()
  const { runtimes, status } = useSnapshot()
  const agents = runtimes.map(runtime => runtime.id).join()
  const [archived, setArchived] = useState<number | null>(null)
  // The group is built anew at every render; a read takes the latest.
  const latest = useRef(group)
  latest.current = group
  /* One read at a time, over every page. A change during it waits for its end, or a long archive that changes often
     would never be read to the end (`Archive.tsx` reads the same way). */
  const reading = useRef<{ again: boolean } | null>(null)
  const load = useCallback(async (): Promise<void> => {
    if (reading.current) { reading.current.again = true; return }
    const mine = { again: false }
    reading.current = mine
    try {
      const count = await store.countArchivedIn(latest.current)
      if (reading.current === mine) setArchived(count)
    } catch {
      if (reading.current === mine) setArchived(null)
    } finally {
      if (reading.current === mine) {
        reading.current = null
        if (mine.again) void load()
      }
    }
  }, [store])
  // A read for another project, or of a window that has closed, is nobody's.
  useEffect(() => () => { reading.current = null }, [group.root])
  useEffect(() => { void load() }, [load, group.root, agents, status])
  useEffect(() => store.onArchiveChanged?.(() => void load()), [store, load])

  if (archived === null) return null
  if (archived === 0) return <LeftColumnEmpty>No conversations yet — ⌘N starts one here.</LeftColumnEmpty>
  return (
    <LeftColumnEmpty>
      {archived === 1 ? '1 conversation is' : `${archived} conversations are`} in{' '}
      <Button variant="link" size="content-min"
        onClick={() => store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'archive', focus: null } })}>
        Settings › Archive
      </Button>
      . ⌘N starts a new one.
    </LeftColumnEmpty>
  )
}
