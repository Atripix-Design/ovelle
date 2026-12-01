import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const temporal = new Set(['date', 'time', 'datetime-local', 'month', 'week'])
const native = new Set(['checkbox', 'color', 'file', 'number', 'radio', 'range'])
const nativeTags = new Set(['select', 'meter', 'progress'])

function constantStrings(expression) {
  if (!expression) return []
  if (ts.isStringLiteralLike(expression)) return [expression.text]
  if (ts.isJsxExpression(expression) || ts.isParenthesizedExpression(expression) ||
      ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) return constantStrings(expression.expression)
  if (ts.isConditionalExpression(expression)) return [...constantStrings(expression.whenTrue), ...constantStrings(expression.whenFalse)]
  return []
}

export function nativeWidgets(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const matches = []
  function visit(node) {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tag = node.tagName.getText(file)
      const type = node.attributes.properties.find(attribute =>
        ts.isJsxAttribute(attribute) && attribute.name.getText(file) === 'type')
      const values = constantStrings(type?.initializer)
      const matched = values.find(value => temporal.has(value)) ?? (tag === 'input' ? values.find(value => native.has(value)) : undefined)
      const isTemporal = temporal.has(matched)
      if (matched || nativeTags.has(tag)) {
        const widget = matched ? `${tag} type="${matched}"` : tag
        // Track existing consumers precisely. A new use in the same file is still a regression.
        const signature = createHash('sha256').update(node.getText(file).replace(/\s+/g, ' ')).digest('hex').slice(0, 16)
        matches.push({ widget, signature, isTemporal, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return matches
}

function* sources(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = resolve(folder, entry.name)
    if (entry.isDirectory() && !['node_modules', 'out', 'dist', 'coverage', '.vite'].includes(entry.name)) yield* sources(path)
    else if (entry.isFile() && /\.[jt]sx$/.test(entry.name)) yield path
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const baseline = JSON.parse(readFileSync(new URL('./native-widgets-existing.json', import.meta.url), 'utf8'))
  const allowed = new Map(Object.entries(baseline))
  const rejected = []
  for (const folder of ['apps', 'packages/ui/src']) {
    for (const path of sources(resolve(root, folder))) {
      const file = relative(root, path).split(sep).join('/')
      for (const { widget, line, signature, isTemporal } of nativeWidgets(file, readFileSync(path, 'utf8'))) {
        const key = `${file}:${widget}:${signature}`
        if (!isTemporal && (allowed.get(key) ?? 0) > 0) allowed.set(key, allowed.get(key) - 1)
        else rejected.push(`${file}:${line} uses ${widget}`)
      }
    }
  }
  if (rejected.length) {
    console.error('Unapproved browser-native widgets. Use Ovelle components or a styled semantic primitive.\n' + rejected.join('\n'))
    process.exitCode = 1
  } else {
    console.log('Native widget guard passed. No browser date/time widgets or new unmanaged native widgets.')
  }
}
