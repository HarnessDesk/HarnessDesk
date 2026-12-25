import { createContext } from 'react'

import { sanitizeText } from '../../lib/sanitize-text'

/** Shared drawings take plain text. The desktop supplies its transcript reader. */
export const FlowWordsContext = createContext(sanitizeText)
