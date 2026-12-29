import { Row, Rows, Switch } from '../design'
import { useStore } from '../state/context'
import { useSavedSwitch } from './use-saved-switch'

/** Whether a chat nobody named gets a name from its own agent after the first answer. */
export default function SettingsChatNames() {
  const store = useStore()
  const names = useSavedSwitch(() => store.loadNameChats(), (value) => store.setNameChats(value))
  return <Rows>
    <Row
      title="Name chats automatically"
      tooltip="After the first answer the chat’s own agent is asked for a short name. Off, a chat is called by your first words. A name you give always stays."
      control={<Switch aria-label="Name chats automatically" {...names} />}
    />
  </Rows>
}
