/**
 * An assistant asking to use this desk is a question on the computer, and the
 * person is looking at the assistant's window when it is asked. Each new
 * question brings HarnessDesk forward once; the same one, still open while
 * something else changes, never takes the focus a second time.
 */
export const createAskFront = (show) => {
  let known = new Set()
  return (notification) => {
    if (notification?.method !== 'assistants/changed') return
    const asking = notification.params.asking.map((ask) => ask.id)
    const fresh = asking.some((id) => !known.has(id))
    known = new Set(asking)
    if (fresh) show()
  }
}
