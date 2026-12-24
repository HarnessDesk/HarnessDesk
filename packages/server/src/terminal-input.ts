import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'

/** What a person types at `harnessdesk-host`. */

export const interactive = (): boolean => process.stdin.isTTY === true && process.stdout.isTTY === true

const LINE_MAX = 4096

/** Asks on the terminal. A closed terminal or Ctrl-C is an empty answer, which every question here reads as no. */
const question = async (text: string, output: NodeJS.WritableStream, listening?: () => void): Promise<string | null> => {
  // Making the interface is what stops the terminal showing what is typed.
  const prompt = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  const closed = new AbortController()
  prompt.once('close', () => closed.abort())
  prompt.once('SIGINT', () => prompt.close())
  try {
    const answer = prompt.question(text, { signal: closed.signal })
    listening?.()
    return await answer
  }
  catch (error) { if (closed.signal.aborted) return null; throw error }
  finally { prompt.close() }
}

export const askLine = async (text: string): Promise<string> => {
  const answer = await question(text, process.stdout)
  if (answer === null) process.stdout.write('\n')
  return answer ?? ''
}

/** A secret is never shown as it is typed. With no terminal it is the first line of standard input. */
export const askSecret = async (text: string): Promise<string> => {
  if (!process.stdin.isTTY) {
    let given = ''
    // As a stream of text: a pipe may cut a character in two, and the halves read apart are another passphrase.
    process.stdin.setEncoding('utf8')
    for await (const chunk of process.stdin) {
      given += String(chunk)
      if (given.includes('\n') || given.length > LINE_MAX) break
    }
    return given.split('\n', 1)[0]!.replace(/\r$/, '')
  }
  const unseen = new Writable({ write: (_chunk, _encoding, done) => { done() } })
  // Asked once nothing typed is shown and an answer is waited for: one pasted at the prompt is neither on the screen nor lost.
  const answer = await question('', unseen, () => { process.stderr.write(text) })
  process.stderr.write('\n')
  if (answer === null) throw new Error('Nothing was typed. The host was not started.')
  return answer
}
