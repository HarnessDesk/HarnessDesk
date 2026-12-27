import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'

/** By their full paths, because an app can start with no `PATH`. One that does not answer in a second is stopped. */
const run = async (program: string, ...args: string[]): Promise<string> =>
  (await promisify(execFile)(program, args, { encoding: 'utf8', timeout: 1000, killSignal: 'SIGKILL' })).stdout

const UUID = /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i
export const MAC_TICK = 'not asked'

/**
 * Which Mac this is and which boot. Which start of a process has a number is left unasked, and said the same way for
 * all of them: a number that is alive in the boot it was given in counts as running, as it always did here.
 */
export const macStart = async (ask = run): Promise<{ space: string; boot: string; tick: string } | null> => {
  const [machine = '', boot = ''] = (await ask('/usr/sbin/sysctl', '-n', 'kern.uuid', 'kern.bootsessionuuid')).split('\n')
  if (!UUID.test(machine) || !UUID.test(boot)) return null
  // Only ever compared, so the Mac's own id does not have to be in the file.
  return { space: `mac ${createHash('sha256').update(`desk writer ${machine}`).digest('hex')}`, boot, tick: MAC_TICK }
}

/** Whether an open file is on a volume of a disk that this Mac has itself. A folder of another machine has no disk here. */
export const onMacDisk = async (
  handle: { stat(): Promise<{ dev: number }> },
  ask = run,
  diskOf: (node: string) => Promise<number> = async node => (await stat(node)).rdev,
): Promise<boolean> => {
  const { dev } = await handle.stat()
  for (const line of (await ask('/sbin/mount')).split('\n')) {
    // The last brackets are the mount's own. A volume's name comes before them, and may have some in it.
    const [, node, options] = /^(\/dev\/disk\w+) on .* \(([^()]*)\)$/.exec(line) ?? []
    if (!node || !options || await diskOf(node).catch(() => null) !== dev) continue
    const [name, ...rest] = options.split(', ')
    return (name === 'apfs' || name === 'hfs') && rest.includes('local')
  }
  return false
}
