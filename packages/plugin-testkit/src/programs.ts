import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { join } from 'node:path'

/** One run of a scripted program, as the plugin's `ctx.shell.run` or `ctx.programs.run` started it. */
export interface ProgramCall {
  readonly program: string
  readonly args: readonly string[]
  /** Where it ran: the checkout the call was admitted to, or the job's folder the plugin named. */
  readonly cwd: string
}

/** What a scripted program prints and exits with. Left out: nothing, and 0. */
export interface ProgramReply {
  readonly stdout?: string
  readonly stderr?: string
  readonly exitCode?: number
}

/**
 * How a program answers: always the same, or from what it was asked and the
 * variables it ran with, the plugin's own (`ctx.programs`) among them. A
 * function that answers `undefined` did not expect the call; the program then
 * fails, and the call is listed in `Kit.unexpected`.
 */
export type ProgramScript = ProgramReply | ((call: ProgramCall, env: Readonly<Record<string, string>>) => ProgramReply | undefined | Promise<ProgramReply | undefined>)

const NAME = /^[A-Za-z0-9._+-]+$/

/** The program each stub runs: it hands the call to the kit and prints what it is told. */
const STUB = (port: number): string => `import { connect } from 'node:net'
const [program, ...args] = process.argv.slice(2)
const socket = connect(${port}, '127.0.0.1')
let reply = ''
socket.setEncoding('utf8')
socket.on('data', (chunk) => { reply += chunk })
socket.on('error', (error) => { process.stderr.write('test kit program: ' + error.message + '\\n'); process.exitCode = 127 })
socket.on('end', () => {
  const answer = JSON.parse(reply || '{}')
  process.stdout.write(answer.stdout ?? '', () => process.stderr.write(answer.stderr ?? '', () => { process.exitCode = answer.exitCode ?? 0 }))
})
socket.end(JSON.stringify({ program, args, cwd: process.cwd(), env: process.env }) + '\\n')
`

const quoted = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

/**
 * Scripted programs, found first on the search path a plugin's `ctx.shell`
 * programs run with. Each is a real executable the host starts as it would
 * start the real one, in the same checkout and with the same environment, so
 * the call crosses the permission gate exactly as in production; only what it
 * prints comes from the test.
 */
export class Programs {
  readonly ran: ProgramCall[] = []
  readonly unexpected: ProgramCall[] = []
  readonly #scripts = new Map<string, ProgramScript>()
  #server: Server | null = null

  constructor(readonly directory: string) {}

  async start(scripts: Readonly<Record<string, ProgramScript>>): Promise<void> {
    this.#server = createServer({ allowHalfOpen: true }, (socket) => {
      let text = ''
      socket.setEncoding('utf8')
      socket.on('data', (chunk: string) => { text += chunk })
      socket.on('error', () => socket.destroy())
      socket.on('end', () => {
        void this.#answer(text).then((reply) => socket.end(JSON.stringify(reply)))
      })
    })
    const server = this.#server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    // A stub only connects while the host runs it for a call the test awaits,
    // so the server never has to hold the process open itself: a test that
    // fails before it disposes its kit still lets the process end.
    server.unref()
    await mkdir(this.directory, { recursive: true })
    await writeFile(join(this.directory, '.kit-program.mjs'), STUB((server.address() as AddressInfo).port))
    for (const [name, script] of Object.entries(scripts)) await this.set(name, script)
  }

  /** Scripts a program, or scripts it again. */
  async set(name: string, script: ProgramScript): Promise<void> {
    if (!NAME.test(name)) throw new Error(`${JSON.stringify(name)} is not a program name a search path can find; name it without a folder.`)
    const launcher = join(this.directory, name)
    if (!this.#scripts.has(name)) {
      await writeFile(launcher, `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(join(this.directory, '.kit-program.mjs'))} ${quoted(name)} "$@"\n`)
      await chmod(launcher, 0o755)
    }
    this.#scripts.set(name, script)
  }

  async #answer(text: string): Promise<ProgramReply> {
    let call: ProgramCall
    let env: Readonly<Record<string, string>>
    try {
      ({ env, ...call } = JSON.parse(text) as ProgramCall & { env: Readonly<Record<string, string>> })
    } catch {
      return { stderr: 'test kit program: the call could not be read\n', exitCode: 127 }
    }
    this.ran.push(call)
    const script = this.#scripts.get(call.program)
    let reply: ProgramReply | undefined
    try {
      reply = typeof script === 'function' ? await script(call, env) : script
    } catch (error) {
      return { stderr: `test kit program: the script for ${call.program} threw: ${error instanceof Error ? error.message : String(error)}\n`, exitCode: 70 }
    }
    if (reply === undefined) {
      this.unexpected.push(call)
      return { stderr: `test kit program: nothing is scripted for ${[call.program, ...call.args].join(' ')}\n`, exitCode: 127 }
    }
    return reply
  }

  async stop(): Promise<void> {
    const server = this.#server
    this.#server = null
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
