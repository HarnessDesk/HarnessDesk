import { z } from 'zod'
import { DeviceId, Name, PublicKey, Secret16, Secret32, Signature } from './ids.js'

/**
 * Messages inside the encrypted session (plaintext kind 0x01, UTF-8 JSON).
 * The first one from the phone is `auth` or `enroll`; nothing else is answered before that.
 */
export const AuthMessage = z.object({ t: z.literal('auth'), dev: DeviceId, sig: Signature })
/** `sig` is devicePub's signature over handshakeEnrollMessage(th) of the connection it is sent on: the key is shown to be held. */
export const EnrollMessage = z.object({ t: z.literal('enroll'), secret: Secret16, devicePub: PublicKey, name: Name, sig: Signature })
export const FirstPhoneMessage = z.discriminatedUnion('t', [AuthMessage, EnrollMessage])
export type FirstPhoneMessage = z.infer<typeof FirstPhoneMessage>

const Position = { epoch: z.string().min(1).max(64), seq: z.number().int().nonnegative() }

/**
 * What the desk runs on, so a phone can call it a Mac or a PC. Left out on any other platform and by an older desk, and
 * then the phone says "computer".
 */
export const DeskPlatform = z.enum(['mac', 'windows', 'linux'])
export type DeskPlatform = z.infer<typeof DeskPlatform>

/** `pushKey` and `kid` repeat the ones `enroll.ok` gave, so a phone that did not keep them has them again. Optional: an older desk leaves them out. */
export const AuthOk = z.object({ t: z.literal('auth.ok'), pushKey: Secret32.optional(), kid: z.number().int().min(1).optional(), platform: DeskPlatform.optional(), ...Position })
export const EnrollOk = z.object({
  t: z.literal('enroll.ok'),
  deviceId: DeviceId,
  pushKey: Secret32,
  kid: z.number().int().min(1),
  platform: DeskPlatform.optional(),
  ...Position,
})
/**
 * Why a sign-in was refused, for a phone to word: it is not on this desk's list, it was removed, or its pairing code is
 * not accepted (expired, used or replaced: the desk does not say which). Left out for every other refusal.
 */
export const RefusalReason = z.enum(['not-paired', 'removed', 'code-rejected'])
export type RefusalReason = z.infer<typeof RefusalReason>
export const ErrorMessage = z.object({ t: z.literal('error'), code: z.number().int(), message: z.string().max(200).optional(), reason: RefusalReason.optional() })

export const Request = z.object({ t: z.literal('req'), id: z.string().min(1).max(64), method: z.string().min(1).max(128), params: z.unknown().optional() })
export const Response = z.discriminatedUnion('ok', [
  z.object({ t: z.literal('res'), id: z.string(), ok: z.literal(true), result: z.unknown().optional() }),
  z.object({ t: z.literal('res'), id: z.string(), ok: z.literal(false), error: z.object({ code: z.string(), message: z.string().max(500) }) }),
])
export const Event = z.object({ t: z.literal('evt'), ...Position, topic: z.string().min(1).max(64), data: z.unknown() })

export const Resume = z.object({ t: z.literal('resume'), epoch: z.string().min(1).max(64), after: z.number().int().nonnegative() })
export const ResumeOk = z.object({ t: z.literal('resume.ok'), epoch: z.string(), from: z.number().int(), to: z.number().int() })
export const ResumeReset = z.object({ t: z.literal('resume.reset'), epoch: z.string() })

export const DeskToPhone = z.union([AuthOk, EnrollOk, ErrorMessage, Response, Event, ResumeOk, ResumeReset])
export const PhoneToDesk = z.union([FirstPhoneMessage, Request, Resume])
export type DeskToPhone = z.infer<typeof DeskToPhone>
export type PhoneToDesk = z.infer<typeof PhoneToDesk>
