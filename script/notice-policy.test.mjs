import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from '@typescript/typescript6'

const root = fileURLToPath(new URL('../', import.meta.url))
const policyFile = 'packages/ui/src/lib/notice-policy.ts'

const readSource = path => {
  const file = relative(root, path)
  return ts.createSourceFile(file, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest)
}

const literalProperty = (object, name) => {
  const property = object.properties.find(property => ts.isPropertyAssignment(property) &&
    (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) && property.name.text === name)
  const value = property?.initializer
  return value && ts.isStringLiteralLike(value) ? value : undefined
}

const policyKinds = () => {
  const source = readSource(join(root, policyFile))
  const table = source.statements.filter(ts.isVariableStatement)
    .flatMap(statement => statement.declarationList.declarations)
    .find(declaration => ts.isIdentifier(declaration.name) && declaration.name.text === 'NOTICE_KINDS')?.initializer
  assert.ok(table && ts.isArrayLiteralExpression(table), `Expected the NOTICE_KINDS array in ${policyFile}`)

  // The table has individual objects and groups of tuples mapped to objects.
  return new Set(table.elements.flatMap(row => {
    if (ts.isObjectLiteralExpression(row)) {
      const kind = literalProperty(row, 'kind')
      assert.ok(kind, `Expected a literal policy kind in ${policyFile}`)
      return [kind.text]
    }
    const map = ts.isSpreadElement(row) && ts.isCallExpression(row.expression) && row.expression.expression
    assert.ok(map && ts.isPropertyAccessExpression(map) && map.name.text === 'map',
      `Expected a mapped policy group in ${policyFile}`)
    const group = ts.skipOuterExpressions(map.expression)
    assert.ok(ts.isArrayLiteralExpression(group), `Expected literal policy rows in ${policyFile}`)
    return group.elements.map(tuple => {
      assert.ok(ts.isArrayLiteralExpression(tuple) && tuple.elements[0] && ts.isStringLiteralLike(tuple.elements[0]),
        `Expected a policy tuple starting with a literal kind in ${policyFile}`)
      return tuple.elements[0].text
    })
  }))
}

test('every literal host notice kind has a renderer policy', () => {
  // The wire accepts any kind, but the renderer hides unregistered kinds.
  // Check both sources here so UI unit tests need no server source inputs.
  const kinds = policyKinds()
  const sources = ts.sys.readDirectory(join(root, 'packages/server/src'), ['.ts'],
    ['**/*.test.ts', '**/*.spec.ts', '**/test/**', '**/tests/**', '**/__tests__/**'])
  const missing = []
  let checked = 0
  for (const path of sources) {
    const file = readSource(path)
    const visit = node => {
      if (ts.isObjectLiteralExpression(node) && literalProperty(node, 'type')?.text === 'notice') {
        const kind = literalProperty(node, 'kind')
        if (kind) {
          checked++
          if (!kinds.has(kind.text)) {
            const { line } = file.getLineAndCharacterOfPosition(kind.getStart(file))
            missing.push(`${kind.text} (${file.fileName}:${line + 1})`)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  assert.ok(checked > 0, 'Expected literal host notice kinds to check')
  assert.deepEqual(missing.sort(), [], 'Host notice kinds missing from the renderer policy')
})
