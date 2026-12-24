import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

/** Collects what nothing holds any more, so that a `WeakRef` says whether something still does. */
export const collectGarbage = async (): Promise<void> => {
  setFlagsFromString('--expose-gc')
  const collect = runInNewContext('gc') as () => void
  // A `WeakRef` read in this turn of the loop keeps what it names until the next one.
  for (let turns = 0; turns < 2; turns++) {
    await new Promise(resolve => setImmediate(resolve))
    collect()
  }
}
