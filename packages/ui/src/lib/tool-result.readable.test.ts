import { describe, expect, it } from 'vitest'
import { readableJson } from './tool-result'

describe('readableJson', () => {
  it('leaves plain structured output as JSON', () => {
    expect(readableJson({ ok: true, count: 2 })).toBe(JSON.stringify({ ok: true, count: 2 }, null, 2))
  })

  it('unwraps a result encoded twice and keeps multi-line text as written', () => {
    const value = { type: 'SearchTool', result_count: 2, content: JSON.stringify({ results: [{ server: 'sim', tools: ['boot', 'tap'] }] }) }
    expect(readableJson(value)).toBe([
      'type: SearchTool',
      'result_count: 2',
      'content:',
      '  results:',
      '    - server: sim',
      '      tools:',
      '        - boot',
      '        - tap',
    ].join('\n'))
    expect(readableJson({ type: 'ReadFile', FileContent: 'line one\n"quoted"\n' })).toBe('type: ReadFile\nFileContent:\n  line one\n  "quoted"')
  })

  it('reads output handed over as raw bytes as the text it is (blind test kenji-22)', () => {
    const bytes = [...new TextEncoder().encode('On branch main\nnothing to commit\n')]
    expect(readableJson({ type: 'Bash', output: bytes })).toBe('type: Bash\noutput:\n  On branch main\n  nothing to commit')
    expect(readableJson({ type: 'Buffer', data: [...new TextEncoder().encode('ready on port 5173')] })).toBe('"ready on port 5173"')
  })

  it('leaves numbers that are not text as numbers', () => {
    expect(readableJson({ scores: [1, 2, 3] })).toBe(JSON.stringify({ scores: [1, 2, 3] }, null, 2))
    expect(readableJson({ bytes: [0, 1, 2, 3, 4, 5, 6, 7, 8] })).toBe(JSON.stringify({ bytes: [0, 1, 2, 3, 4, 5, 6, 7, 8] }, null, 2))
    expect(readableJson({ values: [300, 2, 3, 4, 5, 6, 7, 8] })).toBe(JSON.stringify({ values: [300, 2, 3, 4, 5, 6, 7, 8] }, null, 2))
  })
})
