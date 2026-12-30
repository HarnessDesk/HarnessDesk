import { gitReadCommand } from '@harnessdesk/protocol'

/**
 * Every read a plugin here makes with Git.
 *
 * A filter turns a file into what Git keeps of it, and is a program its settings name. A read uses the ones the person
 * set up for all their projects (Git LFS, say) and none that a project set up for itself, as the desk's own reads do
 * (`git-read.ts` in the server). Those copy the settings first and read with the copy. A plugin can only hand Git
 * arguments, so here the settings are asked for just before each read, and what a project set is said again in the
 * person's words, or as nothing.
 */

interface Shell {
  run(command: string, args: readonly string[]): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>
}

/**
 * The arguments that take a project's own filters out. `listed` is what Git says of its filter settings, each with where it
 * is from. A file that needs one of these is compared as it is; with `keeps`, where Git writes the file down, it fails instead,
 * unless Git would have passed it through nothing either.
 */
export const withoutProjectFilters = (listed: string, keeps: boolean): readonly string[] => {
  const persons = new Map<string, string>()
  const projects = new Map<string, Map<string, string>>()
  const fields = listed.split('\0')
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [key = '', ...value] = fields[at + 1]!.split('\n')
    const end = key.lastIndexOf('.'), name = key.slice('filter.'.length, end)
    // A setting with no value is a yes.
    const says = value.length ? value.join('\n') : 'true'
    if (fields[at] !== 'local' && fields[at] !== 'worktree') persons.set(key, says)
    // Git takes the name of a setting up to the first `=`, so this one cannot be said again.
    else if (name.includes('=')) throw new Error(`Git was not asked: this project has a filter named ${name}, which cannot be left out.`)
    else projects.set(name, (projects.get(name) ?? new Map<string, string>()).set(key.slice(end + 1), says))
  }
  return [...projects].flatMap(([name, set]) => {
    const own = (variable: string): string | undefined => persons.get(`filter.${name}.${variable}`)
    const said = ['clean', 'smudge', 'process'].filter((variable) => set.has(variable)).map((variable) => [variable, own(variable) ?? ''])
    // Git looks at `process` first, and goes by it even where it is said to be nothing.
    const cleans = set.has('process') ? own('process') : own('process') ?? own('clean')
    const wouldClean = set.get('process') ?? own('process') ?? set.get('clean') ?? own('clean')
    said.push(['required', !keeps ? 'false' : cleans ? own('required') ?? 'false' : wouldClean ? 'true' : set.get('required') ?? own('required') ?? 'false'])
    return said.flatMap(([variable, value]) => ['-c', `filter.${name}.${variable}=${value}`])
  })
}

export const gitRead = async (shell: Shell, args: readonly string[], keeps = false): ReturnType<Shell['run']> => {
  const listed = await shell.run('git', gitReadCommand(['config', '--null', '--show-scope', '--get-regexp', '^filter\\.']))
  // 1 is Git's word for none.
  if (listed.exitCode !== 0 && listed.exitCode !== 1) return listed
  return shell.run('git', [...withoutProjectFilters(listed.stdout, keeps), ...gitReadCommand(args)])
}
