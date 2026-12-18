import { createHmac } from 'node:crypto'

export function decodeSeed(seed: string): Buffer {
  const input = seed.replace(/\s/g, '').toUpperCase()
  const data = input.replace(/=+$/, '')
  const invalid = () => new Error('Enter a valid base32 one-time-code key.')
  if (!data || ![0, 2, 4, 5, 7].includes(data.length % 8) ||
      (data !== input && input.length !== Math.ceil(data.length / 8) * 8)) throw invalid()
  const bytes: number[] = []
  let bits = 0
  let value = 0
  for (const char of data) {
    const n = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char)
    if (n < 0) throw invalid()
    value = (value << 5) | n
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((value >>> bits) & 255)
    }
  }
  if (value & ((1 << bits) - 1)) throw invalid()
  return Buffer.from(bytes)
}

/** RFC 6238, six digits and a 30-second step. */
export function timeCode(seed: string, now = Date.now()): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)))
  const hash = createHmac('sha1', decodeSeed(seed)).update(counter).digest()
  const number = hash.readUInt32BE(hash[hash.length - 1]! & 15) & 0x7fffffff
  return String(number % 1_000_000).padStart(6, '0')
}
