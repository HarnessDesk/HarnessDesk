/** These tests push to their own throwaway remotes. */
import { delimiter } from 'node:path'

process.env['PATH'] = (process.env['PATH'] ?? '').split(delimiter).filter(folder => !/[\\/]git-steer-bin[\\/]?$/.test(folder)).join(delimiter)
if (/[\\/]git-steer-bin[\\/]?$/.test(process.env['ZDOTDIR'] ?? '')) {
  if (process.env['HD_GIT_USER_ZDOTDIR']) process.env['ZDOTDIR'] = process.env['HD_GIT_USER_ZDOTDIR']
  else delete process.env['ZDOTDIR']
}
for (const name of Object.keys(process.env)) if (/^HD_(?:GIT|TOOLS)_/.test(name)) delete process.env[name]
