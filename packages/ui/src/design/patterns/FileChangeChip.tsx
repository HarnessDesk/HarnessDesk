import { Chip } from './Settings'

/** A file's change status sits beside its name across the tree and diff list. */
export const FileChangeChip = ({ status }: { status: string }) => (
  <Chip size="sm" tone={status === 'conflicted' ? 'danger' : 'neutral'}
    title={status === 'untracked' ? 'A new file git does not track yet' : undefined}>
    {status === 'untracked' ? 'new' : status}
  </Chip>
)
