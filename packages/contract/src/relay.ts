import { z } from 'zod'
import { DeviceId, UnixSeconds } from './ids.js'

export const CloseCode = {
  BAD_FRAME: 4400,
  UNAUTHORIZED: 4401,
  DESK_OFFLINE: 4404,
  PEER_DROPPED: 4408,
  REPLACED: 4409,
  FRAME_TOO_LARGE: 4413,
  REVOKED: 4423,
  RATE_LIMITED: 4429,
  UNAVAILABLE: 4503,
} as const
export type CloseCodeName = keyof typeof CloseCode
export type CloseCodeValue = (typeof CloseCode)[CloseCodeName]

/** Codes that mean "stop trying" rather than "reconnect". */
export const PERMANENT_CLOSE_CODES: readonly number[] = [CloseCode.UNAUTHORIZED, CloseCode.REVOKED]

export const RelayLimits = {
  maxFrameBytes: 1_048_576,
  maxPhonesPerDesk: 8,
  /** Token bucket per socket. */
  frameBurst: 200,
  framesPerSecond: 100,
  challengeTtlSeconds: 60,
  phoneTicketTtlSeconds: 300,
  deskTokenTtlSeconds: 3600,
  tokenLeewaySeconds: 60,
  /**
   * The longest a phone that can wait (`RelayHeaders.wait`) is held while no desk is connected. The relay then closes
   * it with `DESK_OFFLINE`, as it would have at once without the hold, and the phone's own wait decides when it asks
   * for a ticket again. A held phone counts against `maxPhonesPerDesk` as a connected one does.
   */
  maxHoldSeconds: 6 * 3600,
  /** How often a held phone says `ping`. The relay answers it itself, without waking the room. */
  holdPingSeconds: 25,
  /**
   * A held phone silent this long is taken for gone the next time the room looks (another phone arriving, the desk
   * arriving, or a hold running out), and closed rather than handed to a desk.
   */
  holdSilenceSeconds: 90,
} as const

export const RelayHeaders = {
  challenge: 'x-hd-challenge',
  proof: 'x-hd-proof',
  /** Set by the Worker for the room; always stripped from client requests. */
  role: 'x-hd-role',
  device: 'x-hd-device',
  /**
   * Sent by a phone, with the value `1`, to say it can wait for its desk (`RelayToPhone`). Without it a phone that
   * comes while no desk is connected is closed at once with `DESK_OFFLINE`, as before.
   */
  wait: 'x-hd-wait',
} as const

export const HEARTBEAT_PING = 'ping'
export const HEARTBEAT_PONG = 'pong'

const Conn = z.number().int().min(0).max(0xffffffff)

/** relay -> desk, JSON text. */
export const RelayToDesk = z.discriminatedUnion('t', [
  z.object({ t: z.literal('ready'), maxPhones: z.number().int(), maxFrame: z.number().int() }),
  z.object({ t: z.literal('open'), conn: Conn, dev: DeviceId }),
  z.object({ t: z.literal('gone'), conn: Conn, code: z.number().int() }),
  /**
   * The link of phone `dev` was revoked. Sent to the connected desk whether or not that phone is connected, so a desk
   * learns of an unlink made elsewhere without asking the account. Additive: a desk that predates it ignores it.
   */
  z.object({ t: z.literal('revoked'), dev: DeviceId }),
])
export type RelayToDesk = z.infer<typeof RelayToDesk>

/** A `here`'s number: it counts up on each phone socket, so a `go` answers one `here` and no other. */
const HereNumber = z.number().int().min(1).max(0xffffffff)

/**
 * relay -> phone, JSON text, only on a socket that sent `RelayHeaders.wait`. Binary frames on a phone socket are the
 * desk's, as before; these words are the relay's own and say nothing about the desk beyond whether one is connected.
 *
 * The first message such a phone gets is one of these. `away`: no desk is connected; the relay keeps the socket and
 * drops any binary frame the phone sends, so the phone sends none and waits. It says `ping` every `holdPingSeconds`
 * meanwhile, and is closed with `DESK_OFFLINE` after `maxHoldSeconds`. `since` is when the relay saw the desk's
 * connection end, so the phone can say "last connected at"; it is left out when the relay never saw this desk, or
 * lost sight of it without seeing it leave, and by a relay that predates it. It is the relay's own clock and says
 * nothing of what the desk was doing. `here`: a desk is connected and has been told
 * this phone is there (`open`). The relay drops the phone's binary frames until the phone answers with `go` carrying
 * the same `n`; frames after that reach the desk, so the phone sends `go` and then its handshake. A desk that leaves
 * is said as `away` again, and the phone's session with it is over; a desk that comes or comes back is said as `here`,
 * with a new `n`, and the phone starts a new handshake on the same socket. A frame the phone sent before it read
 * `away` cannot reach the next desk: it arrives before the `go` that answers that desk's `here`.
 *
 * A relay that predates holding sends neither word. A phone that sent `RelayHeaders.wait` tells the two apart by
 * saying `ping` as it opens: a relay that holds says its word before it can answer, so `pong` first means a relay
 * that does not, and the phone starts its handshake at once, as before.
 */
export const RelayToPhone = z.discriminatedUnion('t', [
  z.object({ t: z.literal('away'), since: UnixSeconds.optional() }),
  z.object({ t: z.literal('here'), n: HereNumber }),
])
export type RelayToPhone = z.infer<typeof RelayToPhone>

/** phone -> relay, JSON text, only from a phone that sent `RelayHeaders.wait`: the answer to `here`. */
export const PhoneToRelay = z.discriminatedUnion('t', [
  z.object({ t: z.literal('go'), n: HereNumber }),
])
export type PhoneToRelay = z.infer<typeof PhoneToRelay>

/** desk -> relay, JSON text. */
export const DeskToRelay = z.discriminatedUnion('t', [
  z.object({ t: z.literal('close'), conn: Conn, code: z.number().int().min(4000).max(4999), reason: z.string().max(120).optional() }),
])
export type DeskToRelay = z.infer<typeof DeskToRelay>

/** Binary frames on the desk socket: `conn (u32 big-endian) || payload`. */
export function encodeDeskFrame(conn: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(4 + payload.length)
  new DataView(out.buffer).setUint32(0, conn >>> 0, false)
  out.set(payload, 4)
  return out
}

export function decodeDeskFrame(frame: Uint8Array<ArrayBuffer>): { conn: number; payload: Uint8Array<ArrayBuffer> } | null {
  if (frame.length < 4) return null
  const conn = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0, false)
  return { conn, payload: frame.subarray(4) }
}
