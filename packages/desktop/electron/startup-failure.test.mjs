import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const title = 'HarnessDesk could not start'

async function startupFailure(error, early) {
  const main = await readFile(new URL('./main.mjs', import.meta.url), 'utf8')
  const handler = main.match(/^if \(primaryInstance\) app\.whenReady\(\)\.then\(start\)\.catch\([\s\S]*?^\}\)/m)?.[0]
  assert.ok(handler, 'the startup failure handler is present')

  const calls = []
  const log = { error: (message, { error }) => calls.push(['log', message, error]), flush: async () => {} }
  await runInNewContext(handler, {
    primaryInstance: true,
    app: { whenReady: () => Promise.resolve(), quit: () => calls.push(['quit']) },
    start: () => { throw error },
    logger: early ? null : log,
    Logger: class {
      constructor(_scope, { file }) {
        assert.equal(file, join('synthetic-state', 'logs', 'host.ndjson'))
        return log
      }
    },
    stateDir: 'synthetic-state',
    join,
    process: { stderr: { write: text => calls.push(['stderr', text]) } },
    dialog: { showErrorBox: (...args) => calls.push(['dialog', ...args]) },
  })
  return calls
}

test('startup explains how to reopen sessions saved by a newer HarnessDesk', async () => {
  const error = Object.assign(new Error('Session index is from a newer schema'), {
    code: 'SESSION_INDEX_TOO_NEW',
    stack: 'Error: Session index is from a newer schema\n    at openSessionDatabase',
  })
  const calls = await startupFailure(error, true)
  const dialog = [
    'dialog', title,
    'A newer version of HarnessDesk saved these sessions. Nothing has to be deleted.\n\nOpen that version again or update this copy of HarnessDesk.',
  ]
  assert.deepEqual(calls.find(([kind]) => kind === 'dialog'), dialog)
  assert.deepEqual(calls, [
    ['log', title, error.stack],
    ['stderr', `${title}: ${error.stack}\n`],
    dialog,
    ['quit'],
  ])
})

test('other startup failures still show the full error', async () => {
  const error = Object.assign(new Error('Could not open a file'), {
    stack: 'Error: Could not open a file\n    at start',
  })
  assert.deepEqual(await startupFailure(error, false), [
    ['log', title, error.stack],
    ['stderr', `${title}: ${error.stack}\n`],
    ['dialog', title, error.stack],
    ['quit'],
  ])
})
