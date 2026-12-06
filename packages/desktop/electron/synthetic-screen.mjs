/**
 * The phone screen's synthetic desk (docs/phone-screen.md): the helper draws a pattern instead of the real desk, and
 * the host treats the macOS grants as given. It is for development and test rigs, so it only ever reaches a build
 * that runs out of a checkout; a packaged app ignores the variable, whatever its environment carries.
 */
export const syntheticScreen = ({ packaged, env }) => !packaged && env.HD_SCREEN_SYNTHETIC === '1'
