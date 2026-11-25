const REPOSITORY = 'https://github.com/HarnessDesk/HarnessDesk'

/**
 * Where the Help menu sends a person: the project's own docs, its changelog
 * and its issue form, and nowhere else. The menu only hands one of these to
 * the OS browser; the app makes no request to them itself.
 *
 * A packaged build is a release with a page of its own. A build run from a
 * checkout has no such page, so it reads the changelog on `main`.
 */
export const helpLinks = ({ version, packaged }) => ({
  documentation: `${REPOSITORY}/blob/main/docs/README.md`,
  whatsNew: packaged ? `${REPOSITORY}/releases/tag/v${version}` : `${REPOSITORY}/blob/main/CHANGELOG.md`,
  reportIssue: `${REPOSITORY}/issues/new`,
})
