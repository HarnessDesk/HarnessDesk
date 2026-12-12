import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import * as editor from './index'

// Importing the patch view must not load the file editing engine.
vi.mock('./CodeView', () => { throw new Error('CodeMirror loaded by the patch entrypoint') })
vi.mock('./languages', () => { throw new Error('Language engines loaded by the patch entrypoint') })

describe('the editor patch entrypoint', () => {
  it('exports the synchronous patch view without loading file editing engines', () => {
    expect(editor).toHaveProperty('DiffView')
    const markup = renderToStaticMarkup(<editor.DiffView diff={'@@ -1 +1 @@\n-before\n+after'} />)
    expect(markup).toContain('before')
    expect(markup).toContain('after')
  })

  it('draws every line with no fold of its own when its container owns the fold (#2525)', () => {
    const diff = ['@@ -1,0 +1,450 @@', ...Array.from({ length: 450 }, (_, i) => `+line ${i}`)].join('\n')
    expect(renderToStaticMarkup(<editor.DiffView diff={diff} />)).toContain('more lines')
    const open = renderToStaticMarkup(<editor.DiffView diff={diff} unfolded />)
    expect(open).not.toContain('more lines')
    expect(open).toContain('line 449')
  })

  it('tells a binary patch from an empty one (#2453)', () => {
    expect(editor.isBinaryDiff('diff --git a/a.png b/a.png\nBinary files a/a.png and b/a.png differ')).toBe(true)
    expect(editor.isBinaryDiff('diff --git a/a.png b/a.png\nGIT binary patch\nliteral 3')).toBe(true)
    expect(editor.isBinaryDiff('diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-Binary files are fine\n+ok')).toBe(false)
  })

  it('exports the helpers needed by existing readers', () => {
    expect(editor).toHaveProperty('countFileChange')
    expect(editor).toHaveProperty('splitByFile')
    expect(editor).toHaveProperty('splitHunks')
    expect(editor).toHaveProperty('wholeTextDiff')
    expect(editor.countFileChange({ kind: { type: 'delete' }, diff: 'one\ntwo' })).toEqual({ added: 0, removed: 2 })
    expect(editor.splitByFile('diff --git a/file.txt b/file.txt\n@@ -1 +1 @@\n-before\n+after')[0]?.path).toBe('file.txt')
    expect(editor.splitHunks('@@ -1 +1 @@\n-before\n+after')).toHaveLength(1)
    expect(editor.wholeTextDiff('before', 'after')).toContain('-before\n+after')
  })
})
