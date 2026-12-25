/**
 * For one list that is read from several places, where a read can take longer
 * than the one after it: a read that began before the one on screen shows
 * nothing. One that failed holds no other back, and says so only where nothing
 * else arrived since it began.
 */
export const newestRead = () => {
  let begun = 0
  let shown = 0
  return {
    /** Call it as the read begins, and one of the two it answers when the read ends. */
    begin: () => {
      const mine = ++begun
      const before = shown
      return {
        show: (list: () => void): void => {
          if (mine < shown) return
          shown = mine
          list()
        },
        failed: (say: () => void): void => {
          if (shown === before) say()
        },
      }
    },
  }
}
