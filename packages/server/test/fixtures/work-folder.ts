import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** A folder for the chats of one test file. It has to be there: the desk starts none in a folder that is gone. */
export const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'hd-work-')))
process.on('exit', () => rmSync(WORK, { recursive: true, force: true }))
