#!/usr/bin/env node
import { main } from './cli.js'
import { serveMcp } from './mcp.js'
const argv = process.argv.slice(2)
// A reader that has seen enough, such as `| head`, closes the pipe. That is no fault, and the command still has its work
// to finish and its own way to end. Only one that prints until it is stopped has nothing left to do, so it is stopped.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') throw error
  if (argv[0] === 'watch' || argv.includes('--watch')) process.emit('SIGINT')
})
// The MCP server is the surface that serves the command table, not a command in it.
if (argv[0] === 'mcp' && !(argv.length === 2 && argv[1] === '--help')) process.exit(await serveMcp(argv.slice(1)))
else process.exitCode = await main(argv)
