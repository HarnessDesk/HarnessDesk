import { useMemo, useRef, useState } from 'react'
import { Button, Chip, PatchHeader, Text, ToolbarGap } from '../design'
import { ChevronIcon } from '../components/Icons'
import type { ReportedLocation } from '../lib/paths'
import { scriptedScrollBehavior } from '../lib/scripted-scroll'
import { countChanges, fileDiffState, type FileDiff } from './diff'
import { DiffOptions, useDiffPreferences } from './DiffOptions'
import { DiffView } from './DiffView'
import type { DiffPrefs } from './diff-prefs'
import styles from './DiffFilesView.module.css'

/** The same diff reader with per-file headings and navigation for an aggregate patch. */
export const DiffFilesView = ({ files, wrap, preferences, locationForPath }: { files: readonly FileDiff[]; wrap?: boolean | undefined; preferences?: DiffPrefs | undefined; locationForPath?: (path: string) => ReportedLocation }) => {
  const { prefs: saved, set } = useDiffPreferences()
  const prefs = preferences ?? (wrap === undefined ? saved : { ...saved, wrap })
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const sections = useRef(new Map<string, HTMLDivElement>())
  const groups = useMemo(() => {
    const grouped = new Map<string, FileDiff[]>()
    for (const file of files) {
      const folder = prefs.groupByFolder ? file.path.slice(0, file.path.lastIndexOf('/') + 1) || '.' : ''
      const group = grouped.get(folder) ?? []
      group.push(file); grouped.set(folder, group)
    }
    return [...grouped]
  }, [files, prefs.groupByFolder])
  const locationChip = (path: string) => {
    const location = locationForPath?.(path)
    return !location || location === 'inside' ? null : <Chip className={styles.location} tone="neutral" size="sm" title={location === 'outside' ? 'Reported path is outside the known open workspace and conversation roots.' : 'The reported path cannot be located against the known open roots.'}>{location === 'outside' ? 'Outside' : 'Location unknown'}</Chip>
  }
  const toggle = (path: string) => setCollapsed(current => {
    const next = new Set(current)
    if (next.has(path)) next.delete(path); else next.add(path)
    return next
  })
  const reveal = (path: string) => {
    setCollapsed(current => new Set([...current].filter(value => value !== path)))
    requestAnimationFrame(() => sections.current.get(path)?.scrollIntoView({ block: 'start', behavior: scriptedScrollBehavior() }))
  }
  return <div className={styles.files}>
    <div className={styles.toolbar}>
      <Text role="meta">{files.length} {files.length === 1 ? 'file' : 'files'}</Text><ToolbarGap />
      <DiffOptions prefs={prefs} set={set} {...(files.length > 1 ? { files: {
        collapse: () => setCollapsed(new Set(files.map(file => file.path))), expand: () => setCollapsed(new Set()),
      } } : {})} />
    </div>
    {files.length > 1 && prefs.showFiles && <nav aria-label="Changed files" className={styles.list}>
      {groups.map(([folder, entries]) => <div key={folder}>
        {folder && <Text role="meta" data-diff-folder="">{folder}</Text>}
        {/* Each row says what happened to its file, as the working tree's rows do (V1/K4). */}
        {entries.map(file => <div key={file.path} className={styles.entry}><Button variant="ghost" size="sm" className={`${styles.path} ${styles.constrained}`} onClick={() => reveal(file.path)}><span className={styles.pathText}>{file.path || 'Patch'}</span></Button><Chip className={styles.location} tone="neutral" size="sm">{fileDiffState(file.diff)}</Chip>{locationChip(file.path)}</div>)}
      </div>)}
    </nav>}
    {groups.flatMap(([, entries]) => entries).map((file, index) => {
      const count = countChanges(file.diff), open = !collapsed.has(file.path)
      return <div key={`${file.path}-${index}`} ref={element => { if (element) sections.current.set(file.path, element); else sections.current.delete(file.path) }}>
        <PatchHeader>
          <Button variant="ghost" size="sm" className={`${styles.path} ${locationForPath ? styles.constrained : ''}`} onClick={() => toggle(file.path)} aria-expanded={open} title={file.path}>
            <ChevronIcon size={12} style={{ transform: open ? 'rotate(90deg)' : undefined }} /><span className={styles.pathText}>{file.path || 'Patch'}</span>
          </Button>
          {/* The file's own header says what happened to it too: with one file there is no list
              above, and an edited file read as a bare name beside its counts (V1/K4, round 3). */}
          <Chip className={styles.location} tone="neutral" size="sm">{fileDiffState(file.diff)}</Chip>
          {locationChip(file.path)}<ToolbarGap /><span className={styles.counts}><span className={styles.add}>+{count.added}</span> <span className={styles.remove}>−{count.removed}</span></span>
        </PatchHeader>
        {open && <DiffView diff={file.diff} preferences={prefs} options={false} />}
      </div>
    })}
  </div>
}
