/** A refusal that opening the project folder settles: the ones below, and a folder the desk could not verify. */
export const folderRefusal = (text: string): boolean =>
  /The project folder (?:changed or is no longer available|could not be verified)\. Open the intended folder again\./.test(text) ||
  projectNeedsOpening(text)

/** Known host refusals that ask for an unopened or changed project to be opened again. */
export const projectNeedsOpening = (text: string): boolean =>
  text === 'The project folder changed or is no longer available. Open the intended folder again.' ||
  text.includes('is outside every folder and repository opened here. Open it first.') ||
  text.includes('is outside every open workspace. Open its folder first to read from it.') ||
  /The project checkout changed\. Open the project folder again, then (?:preview|try) again\./.test(text) ||
  /(?:This folder became a Git project after you opened it|This project folder could not be read just now)\. Open the folder again, then (?:preview|try) again\./.test(text)
