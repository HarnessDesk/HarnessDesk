import { setReasonCleaner } from '@harnessdesk/protocol'

import { scrubTextStrict } from './phone-redact.js'

/** As long as a reason is worth reading. */
const LIMIT = 500

/*
 * Why nothing answered is shown to the person on this computer, and is kept
 * with the chat, which a phone, an export or a report may carry further. So it
 * is cleaned by the strictest rules the desk has: the ones for a phone.
 */
setReasonCleaner((words) => scrubTextStrict(words, LIMIT))
