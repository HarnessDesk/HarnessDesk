import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

export class HomeFileReadError extends Error {
  readonly wireCode = 'homeFileUnreadable'
  readonly shortMessage: string

  constructor(file: string, cause?: unknown) {
    super(`HarnessDesk could not read ${file}.`, { cause })
    this.shortMessage = `HarnessDesk could not read ${basename(file)}.`
  }
}

function missingOrThrow(file: string, error: unknown): undefined {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new HomeFileReadError(file, error)
}

export function readHomeFile(file: string): Promise<string | undefined> {
  return readFile(file, 'utf8').catch(error => missingOrThrow(file, error))
}

export function readHomeFileSync(file: string): string | undefined {
  try { return readFileSync(file, 'utf8') }
  catch (error) { return missingOrThrow(file, error) }
}
