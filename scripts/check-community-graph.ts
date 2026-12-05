import path from 'node:path'
import { build } from 'esbuild'

const root = path.resolve(import.meta.dirname, '..')
const alias = Object.fromEntries(Object.entries({
    '@activepieces/shared': 'packages/shared/src',
    '@activepieces/pieces-framework': 'packages/pieces/framework/src',
    '@activepieces/pieces-common': 'packages/pieces/common/src',
    '@activepieces/server-utils': 'packages/server/utils/src',
    '@activepieces/engine': 'packages/server/engine/src/main.ts',
    '@veritly/contracts': '../veritly-contracts/typescript/src',
}).map(([name, file]) => [name, path.resolve(root, file)]))

for (const entry of [
    'packages/server/api/src/bootstrap.ts',
    'packages/server/worker/src/bootstrap.ts',
    'packages/server/engine/src/main.ts',
    'packages/pieces/framework/src/index.ts',
    'packages/pieces/core/http/src/index.ts',
    'packages/pieces/community/slack/src/index.ts',
]) {
    const result = await build({
        absWorkingDir: root,
        entryPoints: [entry],
        bundle: true,
        write: false,
        metafile: true,
        platform: 'node',
        format: 'cjs',
        packages: 'external',
        tsconfig: path.join(root, 'tsconfig.base.json'),
        alias,
        logLevel: 'silent',
    })
    const files = Object.keys(result.metafile.inputs)
    const forbidden = files.filter((file) => file.split(/[\\/]/).includes('ee'))
    if (forbidden.length) throw new Error(`Enterprise dependency in ${entry}: ${forbidden.join(', ')}`)
    if (!files.includes('packages/shared/src/index.ts')) throw new Error(`Shared sources were not inspected for ${entry}`)
    console.log(`${entry}: ${files.length} internal modules, zero enterprise dependencies`)
}
