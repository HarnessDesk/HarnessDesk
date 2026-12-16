import type { RuntimeProcess } from '@harnessdesk/protocol'
import { within } from './seat-reads.js'
import { commandShell } from './terminals.js'

/*
 * The runtime gives the host a byte stream and a terminate operation, never
 * a pid. Keep the group leader and its pid together inside that sandbox.
 * The shell receives the line as an argument, never as part of this program.
 * EOF also stops the group if the host loses its connection.
 */
const supervisor = String.raw`
const { spawn, spawnSync } = require('node:child_process')
const { signals } = require('node:os').constants
const windows = process.platform === 'win32'
delete process.env.ELECTRON_RUN_AS_NODE
const child = spawn(process.argv[1], process.argv.slice(2), {
  detached: !windows, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
})
let stopping = false
let code
let escalated = false
function signal(hard) {
  if (!child.pid) return false
  if (windows) {
    const args = ['/pid', String(child.pid), '/t']
    if (hard) args.push('/f')
    return spawnSync('taskkill.exe', args, { stdio: 'ignore', windowsHide: true }).status === 0
  }
  try { process.kill(-child.pid, hard ? 'SIGKILL' : 'SIGTERM'); return true }
  catch { return false }
}
function stop() {
  if (stopping) return
  stopping = true
  if (!signal(false) && !windows && code !== undefined) process.exit(code)
  setTimeout(() => {
    escalated = true
    signal(true)
    // If the leader was still alive, its exit event tells us how it died.
    if (code !== undefined) process.exit(code)
  }, 500)
}
child.once('error', error => { console.error(error.message); process.exitCode = 1; process.stdin.destroy() })
child.once('exit', (status, signalName) => {
  code = status ?? (signals[signalName] ? 128 + signals[signalName] : 1)
  if (escalated || (windows && !stopping)) process.exit(code)
  stop()
  if (!windows) {
    try { process.kill(-child.pid, 0) } catch { process.exit(code) }
  }
})
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
process.stdin.once('data', stop).once('end', stop).resume()
`

export const serverCommand = (line: string) => [process.execPath, '-e', supervisor, '--', ...commandShell(line)]

export async function stopProcess(child: RuntimeProcess, exited: Promise<void>): Promise<void> {
  // Send the stop before the runtime begins its own shutdown.
  void child.write(Buffer.from('stop\n')).catch(() => {})
  if ((await within(() => exited, 1500)).settled === 'value') return
  const killed = await within(() => child.kill(), 1500)
  if (killed.settled === 'error') throw killed.error
  if ((await within(() => exited, 1500)).settled !== 'value') throw new Error('The runtime did not confirm that the server stopped.')
}
