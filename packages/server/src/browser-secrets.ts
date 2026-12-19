/** Memory only. A conversation keeps the masks even if a sign-in is replaced or removed. */
export class BrowserSecrets {
  readonly #seen = new Set<string>()
  readonly #forms = new Set<string>()
  #longestFirst: string[] = []

  remember(secret: string) {
    if (!secret || this.#seen.has(secret)) return
    this.#seen.add(secret)
    const encoded = encodeURIComponent(secret)
    const form = new URLSearchParams({ x: secret }).toString().slice(2)
    for (const value of [secret, encoded, form, Buffer.from(secret).toString('base64')]) {
      this.#forms.add(value)
      this.#forms.add(value.replace(/%[0-9A-F]{2}/g, part => part.toLowerCase()))
      const escaped = JSON.stringify(value).slice(1, -1)
      this.#forms.add(escaped)
      this.#forms.add(JSON.stringify(escaped).slice(1, -1))
    }
    this.#longestFirst = [...this.#forms].sort((a, b) => b.length - a.length)
  }

  readonly redact = (text: string): string => {
    for (const value of this.#longestFirst) text = text.replaceAll(value, '••••')
    return text
  }
}
