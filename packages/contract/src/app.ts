import { z } from 'zod'
import { DeviceId, Name, PublicKey, Secret16, Secret32, Signature } from './ids.js'
import { DeviceKind } from './pairing.js'

/**
 * Messages inside the encrypted session (plaintext kind 0x01, UTF-8 JSON).
 * The first one from the phone is `auth` or `enroll`; nothing else is answered before that.
 */
export const AuthMessage = z.object({ t: z.literal('auth'), dev: DeviceId, sig: Signature })
/** `sig` is devicePub's signature over handshakeEnrollMessage(th) of the connection it is sent on: the key is shown to be held. */
/**
 * `kind` is the device's own claim, and it can only cost it the pairing: a claim that is not the kind the desk made
 * the code for is refused with `code-rejected`, the code left good for the right device. Left out, the code's kind applies.
 */
export const EnrollMessage = z.object({ t: z.literal('enroll'), secret: Secret16, devicePub: PublicKey, name: Name, sig: Signature, kind: DeviceKind.optional() })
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
/** What the desk lets a device do, by its own names. */
export const DeviceTier = z.enum(['read', 'run', 'answer', 'screen'])
export type DeviceTier = z.infer<typeof DeviceTier>
/**
 * What the desk holds this device as, said by the desk as the device signs in or pairs: its kind and the tiers it has.
 * Both are left out by a desk older than kinds. A device that must be held to less than a phone (a browser) shows
 * nothing unless it is told its own kind and exactly the tiers it expects.
 */
const Held = { kind: DeviceKind.optional(), tiers: z.array(DeviceTier).max(4).optional() }

export const AuthOk = z.object({ t: z.literal('auth.ok'), pushKey: Secret32.optional(), kid: z.number().int().min(1).optional(), platform: DeskPlatform.optional(), ...Held, ...Position })
export const EnrollOk = z.object({
  t: z.literal('enroll.ok'),
  deviceId: DeviceId,
  pushKey: Secret32,
  kid: z.number().int().min(1),
  platform: DeskPlatform.optional(),
  ...Held,
  ...Position,
})
/**
 * The same two for a device that hears nothing: an assistant connected through the account, held by a service that has
 * to read what it passes on. It is told its kind and what it may do, and its own id as it pairs. Not a phone's key for
 * notifications, not what the desk runs on, and not where its events stand. The kind is always said, and a message
 * with anything more is not one of these.
 */
const HeldAssistant = { kind: z.literal('assistant'), tiers: z.array(DeviceTier).max(4) }
export const AssistantAuthOk = z.object({ t: z.literal('auth.ok'), ...HeldAssistant }).strict()
export const AssistantEnrollOk = z.object({ t: z.literal('enroll.ok'), deviceId: DeviceId, ...HeldAssistant }).strict()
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
export const DeskToAssistant = z.union([AssistantAuthOk, AssistantEnrollOk, ErrorMessage, Response])
export type DeskToAssistant = z.infer<typeof DeskToAssistant>
export const PhoneToDesk = z.union([FirstPhoneMessage, Request, Resume])
export type DeskToPhone = z.infer<typeof DeskToPhone>
export type PhoneToDesk = z.infer<typeof PhoneToDesk>
