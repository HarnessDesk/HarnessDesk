import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const title = 'HarnessDesk could not start'

async function startupFailure(error, { early = false, ownsWriter = false, stopping = false } = {}) {
  const main = await readFile(new URL('./main.mjs', import.meta.url), 'utf8')
  const handler = main.match(/^if \(primaryInstance\) app\.whenReady\(\)\.then\(start\)\.catch\([\s\S]*?^\}\)/m)?.[0]
  assert.ok(handler, 'the startup failure handler is present')

  const calls = []
  const log = { error: (message, { error }) => calls.push(['log', message, error]), flush: async () => {} }
  const context = {
    primaryInstance: true,
    repairStopping: stopping,
    app: { whenReady: () => Promise.resolve(), quit: () => calls.push(['quit']) },
    start: () => { throw error },
    deskWriter: ownsWriter ? { release: async () => calls.push(['release writer']) } : undefined,
    disposeDesk: async () => { await context.deskWriter.release() },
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
  }
  await runInNewContext(handler, context)
  return calls
}

test('startup explains how to reopen sessions saved by a newer HarnessDesk', async () => {
  const error = Object.assign(new Error('Session index is from a newer schema'), {
    code: 'SESSION_INDEX_TOO_NEW',
    stack: 'Error: Session index is from a newer schema\n    at openSessionDatabase',
  })
  const calls = await startupFailure(error, { early: true, ownsWriter: true })
  const dialog = [
    'dialog', title,
    'A newer version of HarnessDesk saved these sessions. Nothing has to be deleted.\n\nOpen that version again or update this copy of HarnessDesk.',
  ]
  assert.deepEqual(calls.find(([kind]) => kind === 'dialog'), dialog)
  assert.deepEqual(calls, [
    ['log', title, error.stack],
    ['release writer'],
    ['stderr', `${title}: ${error.stack}\n`],
    dialog,
    ['quit'],
  ])
})

test('startup names the unreadable file that holds workspaces and preferences', async () => {
  const error = Object.assign(new Error('HarnessDesk could not read synthetic-state/state.json.'), {
    code: 'STATE_FILE_UNREADABLE',
    stack: 'Error: HarnessDesk could not read synthetic-state/state.json.\n    at load',
  })
  assert.deepEqual(await startupFailure(error), [
    ['log', title, error.stack],
    ['stderr', `${title}: ${error.stack}\n`],
    ['dialog', title, error.message],
    ['quit'],
  ])
})

test('a failure before acquiring the writer still shows the full error', async () => {
  const error = Object.assign(new Error('Could not open a file'), {
    stack: 'Error: Could not open a file\n    at start',
  })
  assert.deepEqual(await startupFailure(error), [
    ['log', title, error.stack],
    ['stderr', `${title}: ${error.stack}\n`],
    ['dialog', title, error.stack],
    ['quit'],
  ])
})

test('a start cut off by a quit gives the desk back without an error box', async () => {
  const calls = await startupFailure(new Error('The desk is closing'), { ownsWriter: true, stopping: true })
  assert.deepEqual(calls.map(([kind]) => kind), ['log', 'release writer'])
})
