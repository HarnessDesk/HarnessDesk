import { answered } from './deadline.mjs'

const detached = () => new Error('The page frame changed.')
const command = (wc, method, params, sessionId) =>
  answered(method, wc.debugger.sendCommand(method, params, sessionId), 2000)

function includesDocument(tree, expected) {
  return (tree.frame.id === expected.id && tree.frame.loaderId === expected.loaderId) ||
    tree.childFrames?.some(child => includesDocument(child, expected))
}

function watchFrames(wc) {
  const sessions = new Map()
  const attaching = new Map()
  const message = (_event, method, params, fromSession) => {
    if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe' &&
        typeof params.sessionId === 'string' && params.sessionId) {
      const { targetId, parentFrameId } = params.targetInfo
      sessions.set(targetId, { targetId, parentFrameId, sessionId: params.sessionId, fromSession })
    }
    if (method === 'Target.detachedFromTarget') {
      attaching.delete(params.sessionId)
      for (const [id, frame] of sessions) {
        if (frame.sessionId === params.sessionId) sessions.delete(id)
      }
    }
  }
  wc.debugger.on('message', message)
  wc.debugger.once('detach', () => wc.debugger.removeListener('message', message))
  return {
    sessions,
    async child(frameId, parentFrameId, parentSession) {
      if (!attaching.has(parentSession)) {
        const ready = command(wc, 'Target.setAutoAttach', {
          autoAttach: true, waitForDebuggerOnStart: false, flatten: true,
          filter: [{ type: 'iframe' }, { exclude: true }],
        }, parentSession).catch(error => {
          attaching.delete(parentSession)
          throw error
        })
        attaching.set(parentSession, ready)
      }
      await attaching.get(parentSession)
      const frame = sessions.get(frameId)
      if (!frame || frame.parentFrameId !== parentFrameId ||
          (frame.fromSession || undefined) !== parentSession) throw detached()
      return frame
    },
  }
}

async function focusedChild(wc, frameId, sessionId, check) {
  const send = (method, params) => {
    check()
    return command(wc, method, params, sessionId)
  }
  const { executionContextId } = await send('Page.createIsolatedWorld', { frameId, worldName: 'harnessdesk-browser-focus' })
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    contextId: executionContextId,
    expression: `(() => {
      let element = document.activeElement;
      while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
      return element?.contentWindow ? element : null;
    })()`,
  })
  if (exceptionDetails) throw detached()
  const objectId = result?.objectId
  if (result?.subtype === 'null') return null
  if (!objectId) throw detached()
  try {
    const [{ node }, { result: { value: index } }] = await Promise.all([
      send('DOM.describeNode', { objectId }),
      send('Runtime.callFunctionOn', {
        objectId, returnByValue: true,
        functionDeclaration: 'function () { return Array.prototype.indexOf.call(window.frames, this.contentWindow) }',
      }),
    ])
    if (!node.frameId || !Number.isInteger(index) || index < 0) throw detached()
    return { id: node.frameId, index }
  } finally {
    await command(wc, 'Runtime.releaseObject', { objectId }, sessionId).catch(() => {})
  }
}

export function createFrameInput() {
  const states = new WeakMap()
  return async (wc, expectedFrame, check) => {
    check()
    const top = wc.mainFrame
    if (!top?.framesInSubtree.some(frame => frame.processId !== top.processId)) return null

    const { frameTree } = await command(wc, 'Page.getFrameTree', {})
    let frameId = frameTree.frame.id
    let frame = top
    let frameToken
    let target
    let state
    while (true) {
      frameToken = frame.frameToken
      const child = await focusedChild(wc, frameId, target?.sessionId, check)
      check()
      if (frame.isDestroyed() || frame.frameToken !== frameToken) throw detached()
      if (!child) break
      // The DOM names the frame's debugger target. Electron's children in
      // frame order tell us which renderer process holds it.
      const next = frame.frames[child.index]
      if (!next || next.isDestroyed()) throw detached()
      if (next.processId !== frame.processId) {
        state = states.get(wc)
        if (!state) {
          state = watchFrames(wc)
          states.set(wc, state)
          wc.debugger.once('detach', () => states.delete(wc))
        }
        target = await state.child(child.id, frameId, target?.sessionId)
        check()
      }
      frame = next
      frameId = child.id
    }

    if (frame.processId === top.processId) return null
    if (!target) throw detached()
    if (expectedFrame) {
      // A saved sign-in names the frame and document it prepared.
      if (frameId !== expectedFrame.id) throw detached()
      const { frameTree: scopedTree } = await command(wc, 'Page.getFrameTree', {}, target.sessionId)
      check()
      if (!includesDocument(scopedTree, expectedFrame)) throw detached()
    }
    return (method, params, beforeInput) => {
      if (frame.isDestroyed() || frame.frameToken !== frameToken || states.get(wc) !== state ||
          state.sessions.get(target.targetId) !== target) throw detached()
      // A child session addresses its own widget. The top-level Input
      // commands follow window focus; do not send one if the child went away.
      beforeInput()
      return command(wc, method, params, target.sessionId)
    }
  }
}
