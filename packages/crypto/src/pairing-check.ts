import { sha256, utf8, type Bytes } from './bytes.js'

/** How many digits the pairing check shows. Six is what a person compares at a glance and reads aloud. */
export const PAIRING_CHECK_DIGITS = 6

/**
 * The short code both screens show when a phone first pairs, so the person can see that the phone asking is the
 * phone in their hand.
 *
 * The phone pins the desk's key from the QR code, so a phone always knows it reached this desk. The desk has no
 * such pin for the phone: anyone holding the pairing code (a photo of the QR, a screen share) can enrol a key of
 * their own and reach the desk's "Allow this phone?". The check closes that gap. It is derived from the handshake
 * transcript hash, which covers both ephemeral keys and both nonces, and from the key the phone enrols, so:
 *
 * - the phone and the desk compute the same code only when they share one handshake and one device key;
 * - a second phone using the same pairing code gets a different transcript and a different key, so the desk
 *   shows a code the person's own phone does not.
 *
 * `SHA-256("hd-pair-check-1\0" ‖ th ‖ devicePub)`, first four bytes big-endian, modulo 10^6, zero-padded to six
 * digits. The modulo bias (2^32 mod 10^6 over 2^32) is below one in four thousand and does not help an attacker,
 * who cannot choose the transcript.
 */
export async function pairingCheckCode(th: Bytes, devicePub: Bytes): Promise<string> {
  const digest = await sha256(utf8('hd-pair-check-1\0'), th, devicePub)
  const value = ((digest[0]! << 24) | (digest[1]! << 16) | (digest[2]! << 8) | digest[3]!) >>> 0
  return String(value % 10 ** PAIRING_CHECK_DIGITS).padStart(PAIRING_CHECK_DIGITS, '0')
}

/** The code as a person reads it: two groups of three. */
export const formatPairingCheck = (code: string): string => `${code.slice(0, 3)} ${code.slice(3)}`
