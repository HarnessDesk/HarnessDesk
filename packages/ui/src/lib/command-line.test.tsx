import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'

import { commandLine } from './command-line'

const options = (text: string): string[] => {
  const html = renderToStaticMarkup(<>{commandLine(text)}</>)
  return [...html.matchAll(/<span[^>]*data-command-option[^>]*>([^<]*)<\/span>/g)].map(match => match[1]!)
}

it('holds every option token whole, and only those', () => {
  expect(options("npm run dev -- --host 127.0.0.1 --port 5173 --strictPort")).toEqual(['--host', '--port', '--strictPort'])
  expect(options('python -m http.server 8000')).toEqual(['-m'])
  expect(options('vite preview --port=4178')).toEqual(['--port=4178'])
  // A hyphen inside a word, and a bare `--`, are not options.
  expect(options('run-dev -- x')).toEqual([])
})

it('keeps the text itself unchanged, so a copy is the command as it ran', () => {
  const text = "npm run dev -- --host 127.0.0.1 --port 5173"
  const html = renderToStaticMarkup(<>{commandLine(text)}</>)
  expect(html.replace(/<[^>]+>/g, '')).toBe(text)
  expect(commandLine('npm test')).toBe('npm test')
})
