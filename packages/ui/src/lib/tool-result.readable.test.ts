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
})
