import type { ComputerAction, ComputerCapability } from '@harnessdesk/protocol'
import { validateComputerAction } from '@harnessdesk/cordis-host'
import type { ComputerCall } from '@harnessdesk/extension-protocol'
/** The parent validates untrusted plugin arguments after checking its lease and manifest. */
export async function answerComputerCall(engine: ComputerCapability, call: ComputerCall): Promise<unknown> {
  if(!call || typeof call!=='object' || !Array.isArray(call.args)) throw new Error('Malformed computer capability request.')
  const args: readonly unknown[]=call.args
  const text=(value:unknown):string=>{if(typeof value!=='string'||!value.trim()||Buffer.byteLength(value,'utf8')>512)throw new Error('An app name or bundle id must contain 1 to 512 UTF-8 bytes.');return value}
  const query=(value:unknown):string=>{if(typeof value!=='string'||Buffer.byteLength(value,'utf8')>1024)throw new Error('The accessibility query must be at most 1024 UTF-8 bytes.');return value}
  switch(call.method) {
    case 'apps': if(args.length)break;return engine.apps()
    case 'open': if(args.length!==1)break;return engine.open(text(args[0]))
    case 'screenshot': if(args.length>1)break;return engine.screenshot(args[0]===undefined?undefined:text(args[0]))
    case 'read': if(args.length<1||args.length>2)break;return engine.read(text(args[0]),args[1]===undefined?undefined:query(args[1]))
    case 'interact': if(args.length!==2||!args[1]||typeof args[1]!=='object')break;validateComputerAction(args[1] as ComputerAction);return engine.interact(text(args[0]),args[1] as ComputerAction)
    default: throw new Error('Unknown computer capability operation.')
  }
  throw new Error('Malformed computer capability argument count.')
}
