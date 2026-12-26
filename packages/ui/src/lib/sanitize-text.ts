/** Plain agent text: retain literal markup, discard terminal control sequences. */
export const sanitizeText = (value: string): string =>
  value
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    // Match the newline normalization of the HTML parser previously used here.
    .replace(/\r\n?/g, '\n')
