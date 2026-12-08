import { expect, it } from 'vitest'

import { committedStatus } from './branch-changes'

it('reads a committed file\'s status from its diff header', () => {
  expect(committedStatus('diff --git a/a b/a\nnew file mode 100644\n--- /dev/null\n+++ b/a')).toBe('added')
  expect(committedStatus('diff --git a/a b/a\ndeleted file mode 100644\n--- a/a\n+++ /dev/null')).toBe('deleted')
  expect(committedStatus('diff --git a/a b/b\nsimilarity index 90%\nrename from a\nrename to b')).toBe('renamed')
  expect(committedStatus('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-new file mode \n+x')).toBe('modified')
})
