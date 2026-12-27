import { signInSite } from '@harnessdesk/protocol'
import { interruptible } from './browser-input.js'
import type { CdpSender } from './browser.js'

type Field = 'username' | 'password' | 'one-time code'
interface Frame { id: string; loaderId: string; url: string }
interface Tree { frame: Frame; childFrames?: Tree[] }

export interface SignInValues {
  username: string
  password: string
  code?: () => string
  beforeInput(secret?: string): void
}
export interface PreparedSignIn {
  url: string
  fill(values: SignInValues): Promise<Field[]>
}

const changed = () => new Error('The sign-in page changed. Check the page and try again.')

async function frames(cdp: CdpSender) {
  const { frameTree } = await cdp.send('Page.getFrameTree') as { frameTree: Tree }
  const site = signInSite(frameTree.frame.url)
  if (!site) throw new Error('Saved sign-ins require an HTTPS or local site.')
  const allowed: Frame[] = []
  function visit({ frame, childFrames }: Tree) {
    if (!frame.id || !frame.loaderId || signInSite(frame.url)?.key !== site!.key) return
    allowed.push(frame)
    childFrames?.forEach(visit)
  }
  visit(frameTree)
  if (!allowed.length) throw changed()
  return { site, allowed }
}

// Keep the node in an isolated world. No credential is interpolated into script.
type Phase = 'has' | 'find' | 'select' | 'submit'
const fieldScript = (kind: Field, phase: Phase) => `(() => {
  const visible = el => {
    if (!el || el.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"]')) return false
    for (let node = el; node; node = node.parentElement) {
      const s = node.ownerDocument.defaultView.getComputedStyle(node)
      if (s.visibility !== 'visible' || s.display === 'none' || s.opacity === '0') return false
    }
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0
  }
  const phase = ${JSON.stringify(phase)}
  for (let w = window; w !== w.top; w = w.parent) {
    if (!visible(w.frameElement)) return false
    if ((phase === 'select' || phase === 'submit') && w.parent.document.activeElement !== w.frameElement) return false
  }
  const usable = el => visible(el) && !el.matches(':disabled') && !el.readOnly &&
    (!el.form || (new URL(el.form.action || location.href, location.href).origin === location.origin &&
      ![...el.form.elements].some(control => control.hasAttribute('formaction'))))
  const kind = ${JSON.stringify(kind)}
  if (phase === 'submit') return usable(window.lastField) && document.activeElement === window.lastField
  const fields = [...document.querySelectorAll('input')].filter(el =>
    ['text','email','tel','number','password'].includes(el.type) && usable(el))
  const tokens = el => el.autocomplete.toLowerCase().split(/\\s+/)
  const matches = (el, pattern) => pattern.test(el.name + ' ' + el.id)
  const otp = el => tokens(el).includes('one-time-code')
  const identified = el => tokens(el).some(t => t === 'username' || t === 'email')
  const current = el => tokens(el).includes('current-password')
  const code = el => otp(el) || (!identified(el) && !current(el) && matches(el, /otp|one.?time|verification.?code|^code | code$/i))
  const password = el => current(el) || el.type === 'password' || matches(el, /password|passwd|pwd/i)
  const all = fields.filter(el => !tokens(el).includes('new-password'))
  const pick = list => list.find(current) || list.find(el => el.type === 'password') || list.find(password)
  // The password decides which form is the sign-in: the other fields come
  // from that same form (or, for fields outside any form, from those), so an
  // unrelated field elsewhere on the page is never filled. A page with no
  // password field is a username or code step, and searches the whole page.
  const secret = pick(all.filter(el => !code(el) && !identified(el)))
  const candidates = secret ? all.filter(el => el.form === secret.form) : all
  const users = candidates.filter(el => el.type !== 'password' && !code(el) && (identified(el) || !password(el)))
  const el = kind === 'username'
    ? users.find(identified) || users.find(el => el.type === 'email' || matches(el, /user|e.?mail|login/i))
    : kind === 'password'
      ? secret
      : candidates.find(otp) || candidates.find(code)
  if (!el) return false
  if (phase === 'has') return true
  if (phase === 'find') return window.lastField = el
  if (window.lastField !== el || document.activeElement !== el) return false
  el.select()
  return usable(el) && document.activeElement === el
})()`

/** Capture the document before asking, including the loaders of eligible child frames. */
export async function prepareSignIn(cdp: CdpSender): Promise<PreparedSignIn> {
  const document = cdp.documentSignal?.()
  const { site, allowed } = await frames(cdp)
  const top = allowed[0]!
  async function check(frame: Frame) {
    const next = await frames(cdp)
    const same = (a: Frame, b: Frame) => a.id === b.id && a.loaderId === b.loaderId
    if (document?.aborted || next.site.key !== site.key || !same(top, next.allowed[0]!) ||
        !next.allowed.some(current => same(frame, current))) throw changed()
  }

  return {
    url: top.url,
    async fill(values) {
      const filled: Field[] = []
      const world = async (frame: Frame) => {
        const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frame.id }) as { executionContextId: number }
        if (!Number.isInteger(executionContextId)) throw changed()
        return executionContextId
      }
      // A frame holding a password field is the sign-in, wherever it sits:
      // a page with a newsletter box on top and the sign-in form in a frame
      // must not be taken for a username-only step. Only when no frame has a
      // password field is the first frame with a matching field used.
      const holdsPassword = async (frame: Frame) => {
        const response = await cdp.send('Runtime.evaluate', {
          contextId: await world(frame), expression: fieldScript('password', 'has'), returnByValue: true,
        }) as { result?: { value?: boolean }; exceptionDetails?: unknown }
        if (response.exceptionDetails || !response.result) throw changed()
        return response.result.value === true
      }
      const signIn: Frame[] = []
      for (const frame of allowed) if (await holdsPassword(frame)) signIn.push(frame)
      for (const frame of signIn.length ? signIn : allowed) {
        await check(frame)
        const executionContextId = await world(frame)
        const field = async (kind: Field, phase: Phase) => {
          const response = await cdp.send('Runtime.evaluate', {
            contextId: executionContextId, expression: fieldScript(kind, phase), returnByValue: phase !== 'find',
          }) as { result?: { value?: boolean; objectId?: string }; exceptionDetails?: unknown }
          if (response.exceptionDetails || !response.result) throw changed()
          return response.result
        }
        for (const kind of ['username', 'password', 'one-time code'] as const) {
          if (kind === 'one-time code' && !values.code) continue
          const target = await field(kind, 'find')
          if (target.value === false) continue
          const { objectId } = target
          if (!objectId) throw changed()
          try {
            await cdp.send('DOM.focus', { objectId })
          } finally {
            await cdp.send('Runtime.releaseObject', { objectId })
          }
          if ((await field(kind, 'select')).value !== true) throw changed()
          await check(frame)
          const text = kind === 'one-time code' ? values.code!() : values[kind]
          values.beforeInput(kind === 'username' ? undefined : text)
          await cdp.send('Input.insertText', { text }, { expectedFrame: frame })
          filled.push(kind)
        }
        const last = filled.at(-1)
        if (!last) continue
        if ((await field(last, 'submit')).value !== true) throw changed()
        await check(frame)
        values.beforeInput()
        const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }
        const input = { dispatched: true }
        try {
          await cdp.send('Input.dispatchKeyEvent', { ...enter, type: 'keyDown', text: '\r' }, { expectedFrame: frame, input })
        } finally {
          if (input.dispatched) {
            const up = { ...enter, type: 'keyUp' }
            const options = { expectedFrame: frame }
            const release = cdp.release?.('Input.dispatchKeyEvent', up, options) ?? cdp.send('Input.dispatchKeyEvent', up, options)
            if (cdp.actionSignal) await interruptible(release, cdp.actionSignal)
            else await release
          }
        }
        break
      }
      return filled
    },
  }
}
