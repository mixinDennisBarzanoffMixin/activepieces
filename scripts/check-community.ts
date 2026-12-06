import path from 'node:path'
import ts from 'typescript'

const root = path.resolve(import.meta.dirname, '..')
const proc = Bun.spawnSync(['git', 'ls-files', '-co', '--exclude-standard', '-z'], { cwd: root })
if (proc.exitCode !== 0) throw new Error('Cannot inventory community edition sources')
const files = [...new Set(proc.stdout.toString().split('\0').filter(Boolean))]
const hits: string[] = []

function forbidden(value: string) {
    return /(^|\/)ee(\/|$)/i.test(value.replaceAll('\\', '/')) || /^(?:@activepieces\/ee(?:[/-]|$)|@ee\/|ee-embed-sdk$)/.test(value)
}

function imports(file: string, value: string) {
    const source = ts.createSourceFile(file, value, ts.ScriptTarget.Latest, true)
    function visit(node: ts.Node) {
        const value = ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node) ? node.head.text : undefined
        if (value && /^(?:\.{1,2}\/|packages\/|@activepieces\/ee|@ee\/|ee-embed-sdk$)/.test(value) && forbidden(value)) {
            hits.push(`${file}:${source.getLineAndCharacterOfPosition(node.pos).line + 1}: ${value}`)
        }
        const spec = ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
            ? node.moduleSpecifier
            : ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require')
                ? node.arguments[0]
                : undefined
        if (spec && ts.isStringLiteralLike(spec) && forbidden(spec.text)) {
            hits.push(`${file}:${source.getLineAndCharacterOfPosition(spec.pos).line + 1}: ${spec.text}`)
        }
        ts.forEachChild(node, visit)
    }
    visit(source)
}

for (const file of files) {
    const source = Bun.file(path.join(root, file))
    if (!await source.exists()) continue
    if (forbidden(file)) hits.push(`${file}: enterprise path`)
    if (/\.[cm]?[jt]sx?$/.test(file)) imports(file, await source.text())
    if (!['package.json', 'turbo.json', 'bun.lock'].includes(path.basename(file)) && !/^tsconfig.*\.json$/.test(path.basename(file))) continue
    const parsed = ts.parseConfigFileTextToJson(file, await source.text())
    if (parsed.error) throw new Error(`Cannot inspect ${file}`)
    function inspect(value: unknown) {
        if (typeof value === 'string' && forbidden(value)) hits.push(`${file}: ${value}`)
        if (Array.isArray(value)) value.forEach(inspect)
        if (value && typeof value === 'object') Object.entries(value).forEach(([key, item]) => {
            if (forbidden(key)) hits.push(`${file}: ${key}`)
            inspect(item)
        })
    }
    inspect(parsed.config)
}

if (hits.length) {
    console.error(`Community boundary failed (${hits.length}):\n${hits.join('\n')}`)
    process.exit(1)
}
console.log(`Community boundary passed (${files.length} tracked and untracked paths; no enterprise paths or imports)`)
