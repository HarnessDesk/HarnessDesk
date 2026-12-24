import { z } from 'zod'
import { Challenge, DeskId, DeviceId, Name, PublicKey, Secret32, Signature, UnixSeconds } from './ids.js'

// The browser approves a short code; only the desk holds the polling secret and private key.
const PollSecret = z.string().min(32).max(64).regex(/^[A-Za-z0-9_-]+$/)
export const DeskLinkCodeRequest = z.object({ userCode: z.string().min(8).max(16) })
/**
 * `recordSecret` is a random secret this computer keeps beside its record id, where losing the desk key cannot take
 * either; the service keeps only its hash, with the record this sign-in is approved as. `replaces` is the record this
 * computer had before its key was new. An approval reuses that record, with this key, instead of adding a second record
 * of the same computer only when the approving account owns it, it is still on the account, and this request shows the
 * secret that record was given; anything else ignores it. A service older than the fields ignores both.
 */
export const StartDeskLinkRequest = z.object({
  deskPub: PublicKey, name: Name, challenge: Challenge, sig: Signature, replaces: DeskId.optional(), recordSecret: Secret32.optional(),
})
export const StartDeskLinkResponse = z.object({
  userCode: z.string(), pollSecret: PollSecret, verifyUrl: z.string().url(),
  expiresAt: UnixSeconds, intervalSeconds: z.number().int().positive(),
})
export const PollDeskLinkRequest = z.object({ pollSecret: PollSecret })
export const PollDeskLinkResponse = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }),
  z.object({ status: z.literal('approved'), deskId: DeskId }),
  z.object({ status: z.literal('denied') }),
])
/**
 * `replaces`: the record of this computer that approving reuses, with its phones still linked. `sameName`: the
 * account's other computers that carry this desk's name and are not that record, which approving may also remove
 * (`ApproveDeskLinkRequest.remove`): a computer signed in again without the id of its old record leaves one behind.
 */
export const LookupDeskLinkResponse = z.object({
  name: Name, deskId: DeskId, expiresAt: UnixSeconds,
  replaces: z.object({ deskId: DeskId, name: Name }).optional(),
  sameName: z.array(z.object({ deskId: DeskId, createdAt: UnixSeconds })).max(8).optional(),
})
/** `remove` names computers from `sameName` to take off the account in the same approval; others are left alone. */
export const ApproveDeskLinkRequest = DeskLinkCodeRequest.extend({ remove: z.array(DeskId).max(8).optional() })
export const ApproveDeskLinkResponse = z.object({ deskId: DeskId, name: Name })

// Additive fields keep older profile responses readable. Nickname never replaces provider identity.
export const AccountProfile = z.object({
  id: z.string().min(1).max(256).optional(),
  nickname: Name.nullable().optional(),
  name: Name.nullable(), email: z.string().email().max(320).nullable(),
  pictureUrl: z.string().url().max(2048).refine((url) => new URL(url).protocol === 'https:').nullable(),
})
/** Null restores the provider name; no client-supplied account or provider fields are accepted. */
export const UpdateAccountProfileRequest = z.object({ nickname: Name.nullable() }).strict()
export const LinkedPhone = z.object({ deviceId: DeviceId, name: Name, lastSeenAt: UnixSeconds.nullable() })
export const DeskAccountResponse = z.object({
  account: AccountProfile,
  desk: z.object({ deskId: DeskId, name: Name }),
  phones: z.array(LinkedPhone),
  /** This service makes pairing codes for assistants. Absent from one that does not, or that is older than the question. */
  assistants: z.boolean().optional(),
})
export const RenameDeskRequest = z.object({ name: Name })
export const RenameDeskResponse = z.object({ deskId: DeskId, name: Name })
export const RevokeDeskRequest = z.object({ deskId: DeskId })
