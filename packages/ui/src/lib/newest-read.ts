/**
 * For one list that is read from several places, where a read can take longer
 * than the one after it: a read that began before the one on screen shows
 * nothing. A newer read that failed shows nothing either, and holds no older
 * one back.
 */
export const newestRead = () => {
  let begun = 0
  let shown = 0
  return {
    /** Call it as the read begins; what it answers runs `show` unless a later read is already on screen. */
    begin: () => {
      const mine = ++begun
      return (show: () => void): void => {
        if (mine < shown) return
        shown = mine
        show()
      }
    },
  }
}
