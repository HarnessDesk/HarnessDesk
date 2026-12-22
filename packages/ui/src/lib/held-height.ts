import { useEffect, useState } from 'react'

/**
 * A height that grows at once and gives space back only after it has stayed
 * smaller for `ms`. For something that must clear what is over it without
 * moving for every line that comes and goes there.
 */
export const useHeldHeight = (height: number, ms: number): number => {
  const [held, setHeld] = useState(height)
  useEffect(() => {
    if (height === held) return
    if (height > held) {
      setHeld(height)
      return
    }
    const timer = setTimeout(() => setHeld(height), ms)
    return () => clearTimeout(timer)
  }, [height, held, ms])
  return Math.max(height, held)
}
