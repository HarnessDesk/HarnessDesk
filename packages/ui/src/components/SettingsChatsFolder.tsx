import { useState } from 'react'
import { MiddleTruncate, Note, Row, RowAction, Rows } from '../design'
import { useSnapshot, useStore } from '../state/context'
import { FolderPicker } from './FolderPicker'

/** One host-owned location; changing it does not move an existing conversation. */
export default function SettingsChatsFolder() {
  const store = useStore()
  const { chatsFolder, chatsFolderProblem } = useSnapshot()
  const [choosing, setChoosing] = useState(false)
  const [saving, setSaving] = useState(false)
  const save = async (path: string | null) => {
    setSaving(true)
    try { return await store.setChatsFolder(path) }
    finally { setSaving(false) }
  }
  return <>
    <Rows><Row title="Chats folder" desc={<MiddleTruncate>{chatsFolder}</MiddleTruncate>} control={<>
      <RowAction disabled={saving} onClick={() => { store.clearChatsFolderProblem(); setChoosing(true) }}>Change…</RowAction>
      <RowAction disabled={saving} onClick={() => { void save(null) }}>Reset</RowAction>
    </>} /></Rows>
    {!choosing && chatsFolderProblem && <Note tone="bad">{chatsFolderProblem}</Note>}
    {choosing && <FolderPicker title="Chats folder" problem={chatsFolderProblem} onChoose={save} onClose={() => { store.clearChatsFolderProblem(); setChoosing(false) }} />}
  </>
}
