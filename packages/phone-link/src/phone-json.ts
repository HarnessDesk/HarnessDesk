// JSON.stringify escapes lone surrogates, including in keys. Swift rejects those escapes.
// Skip escaped backslashes so text containing a literal escape keeps its spelling.
export const phoneJson = (value: unknown): string =>
  JSON.stringify(value).replace(/\\\\|\\u[dD][89a-fA-F][0-9a-fA-F]{2}/g, escape =>
    escape.length === 2 ? escape : '�')
