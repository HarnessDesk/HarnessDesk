/** A transcript may offer a local server; parse the host rather than trusting a prefix. */
export const loopbackUrl = (value: string): string | null => {
  try {
    // Markdown percent-encodes IPv6 brackets in hrefs; restore those delimiters only.
    const address = value.replace(/^(https?:\/\/)%5b([^/?#@]*)%5d(?=[:/?#]|$)/i, '$1[$2]')
    const url = new URL(address)
    return (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username && !url.password &&
      (url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname)) ? url.href : null
  } catch { return null }
}
