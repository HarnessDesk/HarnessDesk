import { expect, it } from 'vitest'
import { sanitizeHtml } from './sanitize'
it('retains relative path:line links while refusing arbitrary schemes and image sources', () => {
  expect(sanitizeHtml('<a href="src/file.ts:12">file</a>')).toContain('href="src/file.ts:12"')
  expect(sanitizeHtml('<a href="README.md:3">notes</a>')).toContain('href="./README.md:3"')
  expect(sanitizeHtml('<a href="javascript:12">bad</a>')).not.toContain('href')
  expect(sanitizeHtml('<img src="src/file.ts:12">')).not.toContain('src=')
})

it('recognizes local path and file URL lines without treating external schemes as paths', async () => {
  const { fileLink, filePathInRoot } = await import('./file-link')
  for (const href of ['src/file.ts:12', 'file:///work/src/file.ts:12', '/work/src/file.ts#L12']) expect(fileLink(href)?.line).toBe(12)
  for (const href of ['https://example.com/file.ts:12', 'javascript:12', 'file://example.com/work/file.ts:12', 'src/file.ts:0', 'src/file.ts:99999999999999999', '/work/bad%00.ts:2']) expect(fileLink(href)).toBeNull()
  expect(filePathInRoot('./src/file.ts', '/work/tree')).toBe('/work/tree/src/file.ts')
  expect(filePathInRoot('../other/file.ts', '/work/tree')).toBeNull()
  expect(filePathInRoot('/work/other/file.ts', '/work/tree')).toBeNull()
})

it('supports conventional bare extensionless filenames without exposing their colon as a URL scheme', async () => {
  const { fileLink } = await import('./file-link')
  expect(fileLink('Makefile:12')).toEqual({ path: 'Makefile', line: 12 })
  expect(fileLink('Dockerfile:3')).toEqual({ path: 'Dockerfile', line: 3 })
  expect(sanitizeHtml('<a href="Makefile:12">build</a>')).toContain('href="./Makefile:12"')
  expect(sanitizeHtml('<a href="javascript:12">bad</a>')).not.toContain('href=')
})

it('decodes a file URL pathname exactly once after URL parsing', async () => {
  const { fileLink } = await import('./file-link')
  for (const [href, path] of [
    ['file:///work/my%20file.ts:12', '/work/my file.ts'],
    ['file:///work/my file.ts:12', '/work/my file.ts'],
    ['file:///work/na%C3%AFve.ts:12', '/work/naïve.ts'],
    ['file:///work/naïve.ts:12', '/work/naïve.ts'],
    ['file:///work/100%25.ts:12', '/work/100%.ts'],
    ['file:///work/literal%2520.ts:12', '/work/literal%20.ts'],
  ]) expect(fileLink(href!)).toEqual({ path, line: 12 })
})

it('finds a line in a Windows checkout from a relative transcript link', async () => {
  const { filePathInRoot } = await import('./file-link')
  expect(filePathInRoot('src/main.ts', 'C:\\work\\demo')).toBe('C:/work/demo/src/main.ts')
})

it('finds a line in a Windows checkout from a file URL', async () => {
  const { fileLink, filePathInRoot } = await import('./file-link')
  expect(fileLink('file:///C:/work/demo/src/main.ts#L12')).toEqual({ path: 'C:/work/demo/src/main.ts', line: 12 })
  expect(fileLink('file://server/share/src/main.ts#L12')).toBeNull()
  expect(filePathInRoot('C:/work/demo/src/main.ts', '/work/demo')).toBeNull()
})

it.each([
  ['c:/WORK/Demo/src/main.ts', 'c:/WORK/Demo/src/main.ts'],
  ['C:/work/demo-other/src/main.ts', null],
  ['D:/work/demo/src/main.ts', null],
  ['src/../../other/main.ts', null],
  ['src\\..\\..\\other\\main.ts', null],
  ['\\\\server\\share\\src\\main.ts', null],
  ['//server/share/src/main.ts', null],
  ['C:src/main.ts', null],
  ['C:/work/demo/', null],
])('resolves %s only when it names a file inside the Windows checkout', async (path, expected) => {
  const { filePathInRoot } = await import('./file-link')
  expect(filePathInRoot(path, 'C:\\work\\demo')).toBe(expected)
})

it('resolves a file link that spells the checkout drive with a different case', async () => {
  const { filePathInRoot } = await import('./file-link')
  expect(filePathInRoot('c:/src/main.ts', 'C:\\')).toBe('c:/src/main.ts')
})
it('normalizes every bare file href into a relative URL, including dotted filenames', () => {
  for (const name of ['README.md', 'zoom.us', 'Makefile']) {
    const host = document.createElement('div'); host.innerHTML = sanitizeHtml(`<a href="${name}:3">file</a>`)
    const href = host.querySelector('a')!.getAttribute('href')!
    expect(href).toBe(`./${name}:3`)
    expect(new URL(href, 'http://127.0.0.1:5273/').protocol).toBe('http:')
  }
})

it('opens a range at its first line, drops a column, and opens a bare file link at the top', async () => {
  const { fileLink } = await import('./file-link')
  for (const href of ['src/cart.js:9-12', 'src/cart.js:9:4', 'src/cart.js:9:4-12:2', 'src/cart.js#L9-L12', 'src/cart.js#L9-12', 'src/cart.js#L9C4']) expect(fileLink(href)).toEqual({ path: 'src/cart.js', line: 9 })
  for (const [href, path] of [['src/cart.js', 'src/cart.js'], ['/work/src/cart.js', '/work/src/cart.js'], ['README.md', 'README.md'], ['Makefile', 'Makefile'], ['.gitignore', '.gitignore'], ['.env.local', '.env.local'], ['run_tests.sh', 'run_tests.sh'], ['CHANGELOG.md', 'CHANGELOG.md'], ['go.mod', 'go.mod'], ['go.sum', 'go.sum'], ['BUILD.bazel', 'BUILD.bazel'], ['BUILD', 'BUILD'], ['Gemfile', 'Gemfile'], ['./main.rs', './main.rs'], ['docs/zoom.us', 'docs/zoom.us'], ['file:///work/my%20file.ts', '/work/my file.ts']] as const) expect(fileLink(href)).toEqual({ path })
  expect(sanitizeHtml('<a href="src/cart.js">cart</a>')).toContain('href="src/cart.js"')
  expect(sanitizeHtml('<a href="README.md">notes</a>')).toContain('href="./README.md"')
})

it('leaves a host written without its scheme, a directory and an anchor unlinked', async () => {
  const { fileLink } = await import('./file-link')
  for (const href of ['example.com', 'zoom.us', 'acme.dev', 'src/', '#usage', '#L12', 'src/cart.js:0-3', 'src/cart.js:abc', 'example.rs', 'example.cc', 'example.sh', 'example.md', 'main.rs', '..', '.', 'https://example.com/src/cart.js']) expect(fileLink(href)).toBeNull()
  expect(sanitizeHtml('<a href="example.com">site</a>')).not.toContain('href=')
  expect(sanitizeHtml('<a href="example.rs">site</a>')).not.toContain('href=')
  expect(fileLink('main.rs:1')).toEqual({ path: 'main.rs', line: 1 })
})
