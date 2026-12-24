/**
 * An assistant asking to use this desk is a question on the computer, and the
 * person is looking at the assistant's window when it is asked. Each new
 * question brings HarnessDesk forward once, and so does each page of the app's
 * own an assistant asks for; the same one, still open while something else
 * changes, never takes the focus a second time.
 */
export const createAskFront = (show) => {
  let known = new Set()
  return (notification) => {
    if (notification?.method !== 'assistants/changed') return
    const { asking, page } = notification.params
    const open = [...asking, ...(page ? [page] : [])].map((one) => one.id)
    const fresh = open.some((id) => !known.has(id))
    known = new Set(open)
    if (fresh) show()
  }
}
