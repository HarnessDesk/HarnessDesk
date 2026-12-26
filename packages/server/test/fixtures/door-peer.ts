import assert from 'node:assert/strict'
import WebSocket from 'ws'

import type { Host } from '../../src/host.js'

/** A raw client on the desk's private door, and the person's side of the page an assistant brings up. */

// A ceiling sized for a starved machine, not a wait: every wait below ends on the
// state it waits for, so a passing run never reaches it (#1289). Windows that prove
// nothing arrives stay short.
export const LOADED_MACHINE_MS = 30_000

/** What an assistant's hello says: who it is, and that it may bring up the page that asks. */
export const assistantHello = (needs: readonly string[] = [], waitMs = 30_000, name = 'example-client') =>
  ({ client: { name, version: '1.0.0' }, protocol: 1, pid: 42, surface: 'mcp', ask: { needs, waitMs } })
/** The page an assistant brought up, once it is there. */
export const askedPage = async (host: Host) => {
  const deadline = Date.now() + LOADED_MACHINE_MS
  for (;;) {
    const [ask] = (await host.call('assistants/state', {})).asking
    if (ask) return ask
    assert.ok(Date.now() < deadline, 'no page asked the person'); await new Promise(r => setTimeout(r, 10))
  }
}
/** Lets an assistant in the way the person does: it asks, and the page is answered. */
export const allowAssistant = async (host: Host, peer: Peer, may: { start?: boolean; settings?: boolean } = {}, name = 'example-client'): Promise<any> => {
  const hello = peer.call('client/hello', assistantHello([], 30_000, name))
  await host.call('assistants/answer', { id: (await askedPage(host)).id, allow: true, start: may.start ?? false, settings: may.settings ?? false })
  return await hello
}
export class Peer {
  readonly messages: any[] = []
  private next = 0
  private pending = new Map<number, (value: any) => void>()
  constructor(readonly socket: WebSocket) {
    socket.on('message', raw => {
      const value = JSON.parse(raw.toString())
      this.messages.push(value)
      if ('id' in value) { this.pending.get(value.id)?.(value); this.pending.delete(value.id) }
    })
    // A call the desk hung up on is answered as such: left waiting, it would hold the whole file until its time ran out.
    socket.on('close', (code, reason) => {
      for (const [id, answer] of this.pending) answer({ id, ok: false, error: { code: 'connectionClosed', message: `${code} ${String(reason)}`.trim() } })
      this.pending.clear()
    })
  }
  static async open(path: string) {
    const socket = new WebSocket(`ws+unix://${path}:/client`)
    const peer = new Peer(socket)
    await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
    return peer
  }
  call(method: string, params: unknown): Promise<any> {
    const id = ++this.next
    return new Promise(resolve => { this.pending.set(id, resolve); this.socket.send(JSON.stringify({ id, method, params })) })
  }
  hello(protocol = 1) { return this.call('client/hello', { client: { name: 'test', version: '1' }, protocol, pid: 42 }) }
  async until(predicate: () => boolean) {
    // Measured in time, not turns: on a loaded machine each 10ms timer fires late.
    const started = Date.now()
    while (Date.now() - started < LOADED_MACHINE_MS) { if (predicate()) return; await new Promise(r => setTimeout(r, 10)) }
    if (predicate()) return
    assert.fail(`notification did not arrive within ${Date.now() - started}ms`)
  }
}
