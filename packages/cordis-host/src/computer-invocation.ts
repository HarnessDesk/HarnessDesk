import { AsyncLocalStorage } from 'node:async_hooks'
export interface ComputerInvocation {
  readonly conversationId: string
  readonly agentName: string
  /** The conversation turn's cancellation, which releases computer ownership. */
  readonly signal?: AbortSignal
  /** Host liveness, checked at every capability dispatch. */
  readonly isActive?: () => boolean
  /** Per-call input cancellation; expiry must not release conversation ownership. */
  readonly inputSignal?: AbortSignal
}
const invocation = new AsyncLocalStorage<ComputerInvocation>()
/** Async descendants retain the context object, but its authority ends with this call. */
export function withComputerInvocation<T>(value: ComputerInvocation, run: () => T): T {
  let active=true
  const controller=new AbortController()
  const current:ComputerInvocation={
    ...value,
    isActive:()=>active && (value.isActive?.() ?? true),
    inputSignal:value.inputSignal ? AbortSignal.any([value.inputSignal,controller.signal]) : controller.signal,
  }
  const revoke=()=>{active=false;controller.abort()}
  try {
    const result=invocation.run(current,run)
    const thenable=result as {then?:unknown}|null|undefined
    if(thenable && typeof thenable.then==='function')return Promise.resolve(result).finally(revoke) as T
    revoke()
    return result
  } catch(error) {revoke();throw error}
}
export function currentComputerInvocation(): ComputerInvocation {
  const value = invocation.getStore()
  if (value?.signal?.aborted) throw new Error('Stopped by the person.')
  if (!value?.conversationId || value.isActive?.()===false) throw new Error('Computer use requires a live conversation invocation.')
  if (value.inputSignal?.aborted) throw new Error('Stopped by the person.')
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
