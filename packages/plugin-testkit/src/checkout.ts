import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** What the scratch checkout starts with: one commit of these files, on this branch. */
export interface CheckoutSpec {
  /** Path inside the checkout to its contents. */
  readonly files?: Readonly<Record<string, string>>
  /** The branch the commit is on. `main` when left out. */
  readonly branch?: string
  /** The first commit's message. */
  readonly message?: string
  /**
   * Branches of a remote called `origin` that point at the first commit, as a
   * fetch would have left them: `['main']` makes `origin/main` resolve.
   */
  readonly remote?: readonly string[]
}

/**
 * Git with nothing of the machine's own: no global or system settings, and
 * the placeholder identity. A test reads the same on every machine.
 */
export const GIT_ENVIRONMENT: Readonly<Record<string, string>> = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Jane Doe',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Jane Doe',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
}

/** A real Git checkout in a scratch folder: the workspace a plugin's calls run in. */
export class Checkout {
  constructor(readonly root: string, readonly branch: string) {}

  static async create(root: string, spec: CheckoutSpec = {}): Promise<Checkout> {
    const branch = spec.branch ?? 'main'
    await mkdir(root, { recursive: true })
    const checkout = new Checkout(root, branch)
    await checkout.git('init', '--quiet', '--initial-branch', branch)
    for (const [path, text] of Object.entries(spec.files ?? {})) await checkout.write(path, text)
    await checkout.commit(spec.message ?? 'Start', { allowEmpty: true })
    for (const name of spec.remote ?? []) await checkout.git('update-ref', `refs/remotes/origin/${name}`, 'HEAD')
    return checkout
  }

  /** Runs Git in the checkout and answers its output, trimmed; a failure throws with Git's own words. */
  async git(...args: string[]): Promise<string> {
    try {
      const { stdout } = await run('git', args, { cwd: this.root, env: { ...process.env, ...GIT_ENVIRONMENT }, maxBuffer: 16 * 1024 * 1024 })
      return stdout.trim()
    } catch (error) {
      const said = (error as { stderr?: string }).stderr?.trim()
      throw new Error(`git ${args.join(' ')} failed${said ? `: ${said}` : ''}`)
    }
  }

  #inside(path: string): string {
    const full = join(this.root, path)
    const back = relative(this.root, full)
    if (isAbsolute(path) || back.startsWith('..') || back === '') throw new Error(`${path} is not a path inside the checkout.`)
    return full
  }

  async write(path: string, text: string | Uint8Array): Promise<void> {
    const full = this.#inside(path)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, text)
  }

  read(path: string): Promise<string> {
    return readFile(this.#inside(path), 'utf8')
  }

  /** Commits everything in the checkout and answers the new commit. */
  async commit(message: string, options: { readonly allowEmpty?: boolean } = {}): Promise<string> {
    await this.git('add', '--all')
    await this.git('commit', '--quiet', '--no-verify', ...(options.allowEmpty ? ['--allow-empty'] : []), '-m', message)
    return this.head()
  }

  head(): Promise<string> {
    return this.git('rev-parse', 'HEAD')
  }
}
