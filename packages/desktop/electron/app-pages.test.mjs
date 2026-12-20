import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import { createGates } from './app-pages.mjs'

/** A stand-in for Electron's `utilityProcess`: each fork is a child that records what it was handed. */
const rig = ({ failPosts = 0 } = {}) => {
  const children = []
  let failing = failPosts
  const utilityProcess = {
    fork: () => {
      const child = Object.assign(new EventEmitter(), {
        lines: [],
        killed: false,
        postMessage(message, ports) {
          if (failing > 0) { failing -= 1; throw new Error('the process is gone') }
          child.lines.push({ message, ports })
        },
        kill() { child.killed = true; child.emit('exit', null) },
      })
      children.push(child)
      return child
    },
  }
  const gates = createGates({ utilityProcess, linePath: '/app-line.mjs', idleMs: 20 })
  return { gates, children }
}
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms))

test("one process reads a plugin's pages, and goes a while after its last line is released", async () => {
  const { gates, children } = rig()
  const first = gates.gate('studio', 'page-1', 'desk-1', () => {})
  const second = gates.gate('studio', 'page-2', 'desk-2', () => {})
  gates.gate('other', 'page-3', 'desk-3', () => {})
  assert.equal(children.length, 2, 'one process for each plugin')
  assert.deepEqual(children[0].lines.map(line => line.ports), [['page-1', 'desk-1'], ['page-2', 'desk-2']])
  first()
  first()
  await wait(40)
  assert.equal(children[0].killed, false, 'a line is still held')
  second()
  await wait(40)
  assert.equal(children[0].killed, true)
  assert.equal(children[1].killed, false, "another plugin's is untouched")
})

test('a line that could not be handed over holds nothing: the process still goes, and its loss is not reported for it', async () => {
  const { gates, children } = rig({ failPosts: 1 })
  const lost = []
  assert.throws(() => gates.gate('studio', 'page-1', 'desk-1', () => lost.push('failed')), /the process is gone/)
  await wait(40)
  assert.equal(children[0].killed, true, 'with no line held, it went after its idle time')
  assert.equal(gates.size(), 0)
  assert.deepEqual(lost, [])

  // A line held beside one that failed keeps it, and only that line hears its loss.
  const { gates: again, children: started } = rig()
  const kept = again.gate('studio', 'page-1', 'desk-1', () => lost.push('kept'))
  started[0].postMessage = () => { throw new Error('the process is gone') }
  assert.throws(() => again.gate('studio', 'page-2', 'desk-2', () => lost.push('failed')))
  await wait(40)
  assert.equal(started[0].killed, false, 'the held line keeps it')
  started[0].emit('exit', 1)
  assert.deepEqual(lost, ['kept'])
  kept()
  assert.equal(again.size(), 0)
})

test("a process that stops tells every line it held, and the next page starts another", () => {
  const { gates, children } = rig()
  const lost = []
  gates.gate('studio', 'page-1', 'desk-1', () => lost.push(1))
  const second = gates.gate('studio', 'page-2', 'desk-2', () => lost.push(2))
  second()
  children[0].emit('exit', 1)
  assert.deepEqual(lost, [1], 'only the line still held')
  gates.gate('studio', 'page-3', 'desk-3', () => {})
  assert.equal(children.length, 2)
})
