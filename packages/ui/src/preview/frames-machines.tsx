import { useState } from 'react'

import { MachinesSettings } from '../components/MachinesSettings'
import { Page, PageOptions } from '../design'
import { useTheme } from '../state/theme'
import type { MachineRow, MachinesBridge } from '../lib/machines'
import { Frame } from './main'
import { SettingsPreviewScope } from './settings-pages'

const lab: MachineRow = { id: 'lab', name: 'Workshop', destination: 'jane@example.com:2222', state: 'not-connected' }
const states: readonly MachineRow[] = [
  { ...lab, state: 'connected' },
  { ...lab, state: 'ready' },
  lab,
  { ...lab, state: 'not-running', detail: 'Start the host on that machine to open its window.' },
  { ...lab, state: 'not-installed', detail: 'Extract the matching host archive on that machine, then run the install command there.',
    command: 'sh ./harnessdesk-host/install.sh' },
  { ...lab, state: 'different-version', detail: 'This app is 1.2.3. The host is 1.2.2. Install a matching release.' },
  { ...lab, state: 'reconnecting' },
]

const MachineFrame = ({ row }: { row: MachineRow }) => {
  const [bridge] = useState<MachinesBridge>(() => {
    let rows: readonly MachineRow[] = [row]
    const open = async () => rows = [{ ...row, state: 'connected' }]
    return {
      list: async () => rows,
      check: async () => ({ state: 'ready' }),
      add: async (name, destination) => rows = [...rows, { id: destination, name, destination, state: 'ready' }],
      open, start: open,
      remove: async id => rows = rows.filter(item => item.id !== id),
      onChange: () => () => {},
    }
  })
  return <Frame id={`settings-machines-${row.state}`} title={`Settings › Machines · ${row.state.replaceAll('-', ' ')}`}>
    <SettingsPreviewScope>
      <Page width="reading"><PageOptions title="Machines" /><MachinesSettings bridge={bridge} initialRows={[row]} /></Page>
    </SettingsPreviewScope>
  </Frame>
}

export const MachinesFrames = () => {
  useTheme()
  return <main className="grid gap-4 p-4">
    {states.map(row => <MachineFrame key={row.state} row={row} />)}
  </main>
}
