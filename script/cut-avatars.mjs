// Preserve the icon generator's existing command while uv resolves its image dependencies.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const generator = fileURLToPath(new URL('./cut-avatars.py', import.meta.url))
execFileSync('uv', ['run', '--script', generator], { stdio: 'inherit' })
