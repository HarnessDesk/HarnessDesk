/*
 * A turn that gave up because nothing answered: what it says, and what may be
 * shown of why.
 */

/**
 * What the turn reads, by the names the agent wears on screen. `service` is
 * the model service it could not reach, where that one is the person's own;
 * empty where its name is not known.
 */
export const noConnectionMessage = (name: string, service: string | null = null): string =>
  `No connection${service === null ? '' : ` to the model service${service && ` ${service}`}`}. ${name} stopped trying.`

/** What the turn reads when the service is there and its answer did not come in time. */
export const noAnswerMessage = (name: string): string => `No answer in time. ${name} stopped trying.`

/** Whether a line is one of those sentences. */
export const isNoConnectionMessage = (text: string): boolean =>
  /^(?:No connection(?: to the model service[^\n]*)?|No answer in time)\. [^\n]+ stopped trying\.$/.test(text)

/** A certificate that would not be accepted: waiting does not mend one, so it is never a lost connection. */
export const namesCertificate = (words: string): boolean =>
  /certificate|\bssl\b|self[-_ ]?signed|\bCERT_[A-Z_]+|UNABLE_TO_(?:VERIFY|GET_ISSUER)|ERR_TLS_/i.test(words)

/** A gateway of the desk's own: loopback, with its token in the path (`GatewaySupervisor`). */
const OWN_GATEWAY = String.raw`http://127\.0\.0\.1:\d+/t/[A-Za-z0-9_-]+[^\s"'<>(),]*`
const GATEWAY_NAMED = new RegExp(String.raw`,?\s*url: ${OWN_GATEWAY}`, 'g')
const GATEWAY_ADDRESS = new RegExp(OWN_GATEWAY, 'g')

/**
 * An error as a person may be shown it, without the address the desk's own
 * gateway listens at or the token in it. Neither says anything about what went
 * wrong: the service that answered, or did not, is behind it. Taken out where
 * the error enters the desk, so no line, detail or saved copy holds them.
 */
export const withoutGatewayAddress = (words: string): string => words.replace(GATEWAY_NAMED, '').replace(GATEWAY_ADDRESS, '…')

let cleaner: ((words: string) => string) | null = null

/**
 * Handed over by the desk when it starts, for the adapters that may not import
 * it: the rules that guard what leaves for a phone (`server/reason-cleaner.ts`).
 */
export const setReasonCleaner = (clean: (words: string) => string): void => { cleaner = clean }

/**
 * Why nothing answered, as it may be asked for. Cleaned by the desk's rules;
 * with no cleaner, nothing is shown rather than something cleaned less well.
 */
export const providerReasonWords = (words: string): string =>
  cleaner ? cleaner(words.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ')).trim() : ''
