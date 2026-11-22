import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseSeat, seatSpec } from '../src/index.js'

test('a model id with a slash in it is seated whole, with or without an effort', () => {
  assert.deepEqual(parseSeat('opencode=opencode-go/kimi-k3.1-pro'), { runtime: 'opencode', model: 'opencode-go/kimi-k3.1-pro' })
  assert.deepEqual(parseSeat('opencode=opencode-go/kimi-k3.1-pro/high'), {
    runtime: 'opencode', model: 'opencode-go/kimi-k3.1-pro', effort: 'high',
  })
  assert.deepEqual(parseSeat('cline=deepseek/deepseek-v4-flash+thinking'), {
    runtime: 'cline', model: 'deepseek/deepseek-v4-flash', thinking: true,
  })
})

test('the plain spellings read as they always did', () => {
  assert.deepEqual(parseSeat('cursor'), { runtime: 'cursor' })
  assert.deepEqual(parseSeat('codex/high'), { runtime: 'codex', effort: 'high' })
  assert.deepEqual(parseSeat('cursor=gpt-5.3-codex/xhigh+thinking'), {
    runtime: 'cursor', model: 'gpt-5.3-codex', effort: 'xhigh', thinking: true,
  })
  assert.deepEqual(parseSeat('codex/'), { runtime: 'codex' })
  assert.deepEqual(parseSeat('claude-code/default'), { runtime: 'claude-code', effort: 'default' }, 'a model-less seat takes any effort word the runtime offers')
  assert.deepEqual(parseSeat('claude-code=opus/default'), { runtime: 'claude-code', model: 'opus', effort: 'default' }, 'a model at the runtime’s default effort')
  assert.deepEqual(parseSeat('opencode=opencode-go/kimi-k3.1-pro/default'), {
    runtime: 'opencode', model: 'opencode-go/kimi-k3.1-pro', effort: 'default',
  })
  assert.deepEqual(parseSeat(seatSpec({ runtime: 'cursor', model: 'gpt-codex', effort: 'default' })), { runtime: 'cursor', model: 'gpt-codex', effort: 'default' })
  assert.deepEqual(parseSeat('cursor/some-vendor-level+thinking'), { runtime: 'cursor', effort: 'some-vendor-level', thinking: true })
  assert.equal(typeof parseSeat('=model'), 'string')
})

test('a seat with a slash in its model reads back from its own spec', () => {
  for (const seat of [
    { runtime: 'opencode', model: 'opencode-go/kimi-k3.1-pro' },
    { runtime: 'opencode', model: 'opencode-go/kimi-k3.1-pro', effort: 'high' },
  ]) assert.deepEqual(parseSeat(seatSpec(seat)), seat)
})
