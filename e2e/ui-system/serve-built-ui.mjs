import { serve } from '../../packages/server/dist/src/server.js'

// The production HTTP handler serves the built catalogue. No RPC or runtime
// connection is needed to exercise its Markdown plates.
const logger = { child() { return this }, info() {}, warn(message, details) { console.error(message, details) } }
await serve({ port: Number(process.argv[2]), uiRoot: 'packages/ui/dist', host: {}, logger })
