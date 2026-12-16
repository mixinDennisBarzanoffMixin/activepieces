import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FlowVersionState } from '@activepieces/shared'
import type { Logger } from 'pino'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Code steps compile customer source with esbuild as the worker's user next to its secrets. They must
// never build or run, even if bun and esbuild are later added to the image.
const spawn = vi.hoisted(() => vi.fn())
vi.mock('../../../src/lib/utils/exec', () => ({ spawnWithKill: spawn }))

const { codeBuilder, CODE_STEPS_UNAVAILABLE } = await import('../../../src/lib/cache/code/code-builder')

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger
let root = ''

afterEach(async () => {
    await rm(root, { recursive: true, force: true })
})

describe('codeBuilder', () => {
    it('never compiles or installs; the step fails with a plain message', async () => {
        root = await mkdtemp(join(tmpdir(), 'code-builder-'))
        await codeBuilder(log).processCodeStep({
            codesFolderPath: root,
            artifact: {
                name: 'step_1',
                flowVersionId: 'fv',
                flowVersionState: FlowVersionState.DRAFT,
                sourceCode: { code: 'import x from "/proc/self/environ"', packageJson: '{"dependencies":{"left-pad":"1.3.0"}}' },
            },
        })
        expect(spawn).not.toHaveBeenCalled()
        const built = await readFile(join(root, 'fv', 'step_1', 'index.js'), 'utf8')
        expect(built).toContain(CODE_STEPS_UNAVAILABLE)
        expect(built).not.toContain('environ')
        const module = { exports: {} as { code: () => Promise<void> } }
        new Function('module', 'exports', built)(module, module.exports)
        await expect(module.exports.code()).rejects.toThrow('not available yet')
    })
})
