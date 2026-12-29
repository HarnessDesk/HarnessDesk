import { useId } from 'react'

import { ChangeStats } from './Change'
import { CodeText, Text } from './Settings'
import { EmptyState } from '../ui/empty-state'
import styles from './ChangeDiff.module.css'

export interface ChangeDiffFile {
  readonly path: string
  readonly added: number
  readonly removed: number
  /** Something in it is not shown here, and its line says where. */
  readonly hidden?: boolean | undefined
  readonly hunks: readonly {
    readonly header: string
    readonly lines: readonly {
      readonly kind: 'context' | 'add' | 'remove'
      readonly number: number | null
      readonly text: string
    }[]
  }[]
}

const lineKinds = {
  context: { mark: ' ', label: 'Context' },
  add: { mark: '+', label: 'Added' },
  remove: { mark: '−', label: 'Removed' },
} as const

/** A read-only view of one file's patch, using the first file when none is selected. */
export const ChangeDiff = ({ files, path = files[0]?.path }: { files: readonly ChangeDiffFile[]; path?: string }) => {
  const label = useId()
  const file = files.find(one => one.path === path)
  if (!file) return <EmptyState title="No file changes" />
  return <div data-slot="change-diff" className="min-w-0 max-w-full">
    <div className="flex min-w-0 items-center gap-2 px-3 py-2">
      <Text id={label} role="row" truncate title={file.path}><CodeText>{file.path}</CodeText></Text>
      <ChangeStats added={file.added} removed={file.removed} className="ml-auto shrink-0" />
    </div>
    {file.hidden && <Text as="p" role="row" className="px-3 pb-2">Part of this is hidden here. See it whole on the computer.</Text>}
    <div role="region" aria-label={`Changes in ${file.path}`} tabIndex={0} className={styles.scroll}>
      {file.hunks.length === 0 ? <Text as="p" role="meta" className="px-3 py-2">No line changes</Text> :
        <table className={styles.lines} aria-labelledby={label}>
          {file.hunks.map((hunk, index) => <tbody key={index}>
            <tr><th scope="rowgroup" colSpan={3} className={styles.header}>{hunk.header}</th></tr>
            {hunk.lines.map((line, index) => <tr key={index} data-kind={line.kind}>
              <td className={styles.number}>{line.number}</td>
              <td className={styles.mark}><span aria-hidden="true">{lineKinds[line.kind].mark}</span><span className="sr-only">{lineKinds[line.kind].label}</span></td>
              <td className={styles.code}><code>{line.text}</code></td>
            </tr>)}
          </tbody>)}
        </table>}
    </div>
  </div>
}
