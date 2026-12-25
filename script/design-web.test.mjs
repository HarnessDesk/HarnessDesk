import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import ts from '@typescript/typescript6'

const root = fileURLToPath(new URL('../', import.meta.url))
const ui = 'packages/ui/src'
const entry = `${ui}/design/web.ts`
const engine = `${ui}/design/patterns/FlowCanvas/Engine.tsx`

function sourceEdges(file, source) {
  if (file.endsWith('.css')) {
    return Array.from(source.matchAll(/@(?:import|reference)\s+(?:url\(\s*)?['"]([^'"]+)['"]/g),
      ([, specifier]) => ({ specifier }))
  }
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const edges = []
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : node
      const named = ts.isImportDeclaration(node) ? clause?.namedBindings : node.exportClause
      const allNamedTypes = named && (ts.isNamedImports(named) || ts.isNamedExports(named)) &&
        named.elements.length > 0 && named.elements.every(item => item.isTypeOnly)
      edges.push({ specifier: node.moduleSpecifier.text, type: clause?.isTypeOnly || (!clause?.name && allNamedTypes) })
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      edges.push({ specifier: node.argument.literal.text, type: true })
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      const argument = node.arguments[0]
      assert.ok(argument && ts.isStringLiteralLike(argument), `Use a literal module reference in ${file}`)
      edges.push({ specifier: argument.text, lazy: node.expression.kind === ts.SyntaxKind.ImportKeyword })
    }
    if (ts.isExternalModuleReference(node) && node.expression && ts.isStringLiteral(node.expression)) {
      edges.push({ specifier: node.expression.text, type: node.parent.isTypeOnly })
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return edges
}

const sink = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|DOMParser|parseFromString|setHTMLUnsafe|parseHTMLUnsafe)\b|\bdangerouslySetInnerHTML(?:['"]\s*\]?)?\s*[:=]|<style\b|\b(?:createElement|createElementNS)\s*\([^)]*['"]style['"]|\bnew\s+CSSStyleSheet\b/

function localTarget(file, specifier) {
  const target = specifier.startsWith('@/') ? `${ui}/${specifier.slice(2)}`
    : specifier.startsWith('.') ? path.posix.join(path.posix.dirname(file), specifier) : null
  if (!target) return null
  const clean = target.split('?')[0]
  const stem = clean.replace(/\.[cm]?js$/, '')
  const found = [clean, ...['.ts', '.tsx', '.js', '.jsx', '.css', '/index.ts', '/index.tsx'].map(ext => stem + ext)]
    .find(candidate => fs.statSync(path.join(root, candidate), { throwIfNoEntry: false })?.isFile())
  assert.ok(found, `Cannot resolve ${specifier} from ${file}`)
  return found
}

function walk({ types, lazy }) {
  const reached = new Set()
  const problems = new Set()
  function visit(file, parents) {
    if (reached.has(file)) return
    reached.add(file)
    const chain = [...parents, file]
    if (/\/(?:state\/store(?:\/|\.)|design\/index\.|editor\/|(?:markdown|toasts?)\.)/i.test(file)) problems.add(chain.join(' → '))
    if (!/\.(?:[cm]?[jt]sx?|css)$/.test(file)) return
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    const match = sink.exec(source)
    if (match) problems.add(`${chain.join(' → ')} uses ${match[0]}`)
    for (const edge of sourceEdges(file, source)) {
      if ((!types && edge.type) || (!lazy && edge.lazy)) continue
      const { specifier } = edge
      if (/^(?:@harnessdesk\/(?:protocol|client)|@codemirror|marked|dompurify|sonner|react-markdown)(?:\/|$)/.test(specifier)) {
        problems.add([...chain, specifier].join(' → '))
      }
      const own = localTarget(file, specifier)
      if (own) visit(own, chain)
    }
  }
  visit(entry, [])
  return { reached, problems }
}

test('the web entry stays independent, including type and async imports', t => {
  const full = walk({ types: true, lazy: true })
  const runtime = walk({ types: false, lazy: true })
  const eager = walk({ types: false, lazy: false })
  t.diagnostic(`Web entry reaches ${runtime.reached.size} own files at runtime and ${full.reached.size} with types (${eager.reached.size} eager runtime files).`)
  assert.equal(full.problems.size, 0, [...full.problems].join('\n'))
  assert.ok(runtime.reached.has(engine), 'The Flow canvas must remain available')
  assert.ok(!eager.reached.has(engine), 'The Flow canvas must stay behind a dynamic import')
})

test('the web graph rejects HTML string writes and injected styles', () => {
  for (const source of [
    "node.innerHTML = markup",
    "node['outerHTML'] = markup",
    "node.insertAdjacentHTML('beforeend', markup)",
    "<div dangerouslySetInnerHTML={{ __html: markup }} />",
    'createElement("div", { "dangerouslySetInnerHTML": value })',
    "const parser = new DOMParser()",
    "const css = document.createElement('style')",
    "<style>{rules}</style>",
  ]) assert.match(source, sink)
  assert.doesNotMatch("type Props = Omit<ElementProps, 'dangerouslySetInnerHTML'>", sink)
})
