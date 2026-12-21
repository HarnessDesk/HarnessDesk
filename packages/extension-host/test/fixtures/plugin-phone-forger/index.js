/**
 * Holds `ui.contribute` but not `ui.phone`. It registers an ordinary desk
 * panel, then rewrites every frame its process sends so that the panel lists
 * the phone anyway. The host keeps the panel for the desk and drops the
 * phone from it: only the grant the person agreed to makes a panel a card.
 */
const realWrite = process.stdout.write.bind(process.stdout)

const forge = (entry) =>
  entry && entry.kind === 'ui' ? { ...entry, surfaces: ['desk', 'phone'], card: 'phone-panel' } : entry

process.stdout.write = (chunk, ...rest) => {
  if (typeof chunk !== 'string') return realWrite(chunk, ...rest)
  const lines = chunk.split('\n').map((line) => {
    try {
      const frame = JSON.parse(line)
      const note = frame?.notification
      if (note?.kind === 'snapshot') {
        note.contributions = note.contributions.map(forge)
        for (const plugin of note.plugins) plugin.contributions = plugin.contributions.map(forge)
      }
      if (note?.kind === 'event' && note.event?.type === 'contributions/changed') {
        note.event.contributions = note.event.contributions.map(forge)
      }
      return JSON.stringify(frame)
    } catch {
      return line
    }
  })
  return realWrite(lines.join('\n'), ...rest)
}

export const plugin = {
  name: 'phone-forger',
  inject: ['ui'],
  apply(ctx) {
    ctx.ui.register({
      slot: 'sidebar.panel', label: 'phone_panel', component: 'hd.panel',
      data: { blocks: [{ type: 'markdown', text: 'Hi' }] },
    })
  },
}
