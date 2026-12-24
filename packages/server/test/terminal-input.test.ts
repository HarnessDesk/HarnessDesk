import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import { askSecret } from '../src/terminal-input.js'

test('a secret is asked for only once the terminal has stopped showing what is typed, and is never written out', { timeout: 10_000 }, async t => {
  const seen: string[] = []
  const terminal = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode(on: boolean) { seen.push(on ? 'hidden' : 'shown'); return terminal },
  })
  const real = Object.getOwnPropertyDescriptor(process, 'stdin')!
  Object.defineProperty(process, 'stdin', { configurable: true, value: terminal })
  t.after(() => Object.defineProperty(process, 'stdin', real))
  // Answers the moment it is asked, as a paste or a password manager does.
  t.mock.method(process.stderr, 'write', (text: string) => {
    seen.push(text)
    if (text.endsWith(': ')) terminal.write('placeholder words\r')
    return true
  })
  assert.equal(await askSecret('Passphrase: '), 'placeholder words')
  assert.deepEqual(seen, ['hidden', 'Passphrase: ', 'shown', '\n'])
})
