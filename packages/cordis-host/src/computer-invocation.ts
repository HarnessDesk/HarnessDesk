import { AsyncLocalStorage } from 'node:async_hooks'
export interface ComputerInvocation { readonly conversationId: string; readonly agentName: string; readonly signal?: AbortSignal }
const invocation = new AsyncLocalStorage<ComputerInvocation>()
export const withComputerInvocation = <T>(value: ComputerInvocation, run: () => T): T => invocation.run(value, run)
export function currentComputerInvocation(): ComputerInvocation {
  const value = invocation.getStore()
  if (!value?.conversationId) throw new Error('Computer use requires a live conversation invocation.')
  if (value.signal?.aborted) throw new Error('Stopped by the person.')
  return value
}

const remoteInvocations = new AsyncLocalStorage<Readonly<Record<string, string>>>()
const callers = new AsyncLocalStorage<string>()
const inputSignals = new AsyncLocalStorage<AbortSignal>()
/** Opaque parent-minted authority. A plugin cannot supply a conversation id. */
export const withComputerRemoteInvocations = <T>(value: Readonly<Record<string,string>> | undefined, run:()=>T):T => remoteInvocations.run(value ?? {},run)
export const withComputerCaller = <T>(value: string, run:()=>T):T => callers.run(value,run)
export function currentComputerRemoteInvocation(): string {
  const caller=callers.getStore(),token=caller ? remoteInvocations.getStore()?.[caller] : undefined
  if(!token) throw new Error('This computer request has no live invocation with a computer permission grant.')
  return token
}
export const withComputerInputSignal = <T>(signal: AbortSignal,run:()=>T):T => inputSignals.run(signal,run)
export const currentComputerInputSignal = ():AbortSignal|undefined => inputSignals.getStore()
