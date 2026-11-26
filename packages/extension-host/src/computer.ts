import type { ComputerAction, ComputerCapability } from '@harnessdesk/protocol'
import { validateComputerAction } from '@harnessdesk/cordis-host'
import type { ComputerCall } from '@harnessdesk/extension-protocol'
/** The parent validates untrusted plugin arguments after checking its lease and manifest. */
export async function answerComputerCall(engine: ComputerCapability, call: ComputerCall): Promise<unknown> {
  if(!call || typeof call!=='object' || !Array.isArray(call.args)) throw new Error('Malformed computer capability request.')
  const args: readonly unknown[]=call.args
  const text=(value:unknown):string=>{if(typeof value!=='string'||!value.trim()||value.length>512)throw new Error('A bounded app name or bundle id is required.');return value}
  switch(call.method) {
    case 'apps': if(args.length)break;return engine.apps()
    case 'open': if(args.length!==1)break;return engine.open(text(args[0]))
    case 'screenshot': if(args.length>1)break;return engine.screenshot(args[0]===undefined?undefined:text(args[0]))
    case 'read': if(args.length<1||args.length>2)break;return engine.read(text(args[0]),args[1]===undefined?undefined:text(args[1]))
    case 'interact': if(args.length!==2||!args[1]||typeof args[1]!=='object')break;validateComputerAction(args[1] as ComputerAction);return engine.interact(text(args[0]),args[1] as ComputerAction)
    default: throw new Error('Unknown computer capability operation.')
  }
  throw new Error('Malformed computer capability argument count.')
}
