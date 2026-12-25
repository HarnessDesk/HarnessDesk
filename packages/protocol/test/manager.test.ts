import assert from 'node:assert/strict'
import { test } from 'node:test'

import { managerEnvironment, withoutKeys } from '../src/manager.js'

test('an agent that manages is started with the machine’s own variables and what says where its sign-in is, nothing else', () => {
  const shell = { PATH: '/bin', HOME: '/home/jane', Path: 'C:\\bin', LC_ALL: 'C', XDG_RUNTIME_DIR: '/run', https_proxy: 'http://127.0.0.1:1', SIGN_IN_HOME: '/x',
    AWS_BEARER_TOKEN_BEDROCK: 'x', AWS_PROFILE: 'work', GOOGLE_APPLICATION_CREDENTIALS: '/x', SOME_GATEWAY: 'x', NODE_OPTIONS: '-r /x', BASH_ENV: '/x', GIT_CONFIG_GLOBAL: '/x', DYLD_INSERT_LIBRARIES: '/x', PATHS: 'x', LC_API_KEY: 'x', XDG_ACCESS_TOKEN: 'x' }
  assert.deepEqual(Object.keys(managerEnvironment(shell, ['SIGN_IN_HOME'])), ['PATH', 'HOME', 'Path', 'LC_ALL', 'XDG_RUNTIME_DIR', 'https_proxy', 'SIGN_IN_HOME'])
})

test('of what the desk itself hands over, a key and a vendor’s own switches stay out, and a sign-in stays', () => {
  const env = { VENDOR_BASE_URL: 'x', VENDOR_HOME: '/x', ANY_API_KEY: 'x', SOME_TOKEN: 'x', AN_OAUTH_TOKEN: 'x', PLAIN: 'x' }
  assert.deepEqual(Object.keys(withoutKeys(env, ['VENDOR_'], ['VENDOR_HOME'])), ['VENDOR_HOME', 'AN_OAUTH_TOKEN', 'PLAIN'])
})
