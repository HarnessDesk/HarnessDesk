import { useState } from 'react'
import type { FileMatch, RuntimeId } from '@harnessdesk/protocol'
import { Button, Dialog, FormStack, Input, RowButton, Rows, Text } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { FileIcon, ImageIcon } from './Icons'
import { useWorkspaceFiles } from './use-workspace-files'

export const AnswerFilePicker = ({ root, runtime, onFile, onImages, onClose }: {
  root: string
  runtime: RuntimeId
  onFile: (file: FileMatch) => void
  onImages?: () => void
  onClose: () => void
}) => {
  const [query, setQuery] = useState('')
  const result = useWorkspaceFiles(root, query, runtime)
  const files = result?.files?.filter(file => file.kind !== 'directory')
  return (
    <Dialog
      title="Attach to your answer"
      onClose={onClose}
      footerAside={onImages && (
        <Button variant="secondary" onClick={onImages}><ImageIcon size={16} />Attach images…</Button>
      )}
    >
      <FormStack>
        <Input
          aria-label="Find a workspace file"
          placeholder="Find a workspace file"
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
        <Rows>
          {files?.map(file => (
            <RowButton
              key={file.path}
              mark={<FileIcon size={16} />}
              title={sanitizeText(file.relativePath)}
              chevron={false}
              onClick={() => onFile(file)}
            />
          ))}
        </Rows>
        {result?.files === null && <Text role="meta" aria-live="polite">File search failed.</Text>}
        {files?.length === 0 && <Text role="meta" aria-live="polite">No matching files.</Text>}
      </FormStack>
    </Dialog>
  )
}
