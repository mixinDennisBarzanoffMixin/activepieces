import path from 'path'
import { defineConfig } from 'vitest/config'

// Change CWD to repo root for compatibility with piece-loader path resolution
const repoRoot = path.resolve(__dirname, '../../..')
process.chdir(repoRoot)

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    testTimeout: 60000,
    hookTimeout: 60000,
    pool: 'forks',
    setupFiles: [path.resolve(__dirname, 'vitest.setup.ts')],
    include: [path.resolve(__dirname, 'test/**/*.test.ts')],
  },
  resolve: {
    alias: {
      '@veritly/email/smtp': path.resolve(__dirname, '../../../../veritly-email/src/smtp.ts'),
      '@veritly/email': path.resolve(__dirname, '../../../../veritly-email/src/index.tsx'),
      '@veritly/report/scrub': path.resolve(__dirname, '../../../../veritly-report/src/scrub.ts'),
      '@veritly/report-export': path.resolve(__dirname, '../../../../app/src/context/file/features/analytics/export.ts'),
      '@veritly/contracts/client': path.resolve(__dirname, '../../../../veritly-contracts/typescript/src/client.ts'),
      '@veritly/contracts/zod': path.resolve(__dirname, '../../../../veritly-contracts/typescript/src/zod.ts'),
      '@veritly/contracts/schema': path.resolve(__dirname, '../../../../veritly-contracts/typescript/src/schema.ts'),
      '@veritly/contracts/query': path.resolve(__dirname, '../../../../veritly-contracts/typescript/src/query.ts'),
      '@veritly/contracts/workflow': path.resolve(__dirname, '../../../../veritly-contracts/typescript/src/workflow.ts'),
      '@veritly/contracts': path.resolve(__dirname, '../../../../veritly-contracts/typescript/src/index.ts'),
      'isolated-vm': path.resolve(__dirname, '__mocks__/isolated-vm.js'),
      '@activepieces/shared': path.resolve(__dirname, '../../../packages/shared/src/index.ts'),
      '@activepieces/pieces-framework': path.resolve(__dirname, '../../../packages/pieces/framework/src/index.ts'),
      '@activepieces/pieces-common': path.resolve(__dirname, '../../../packages/pieces/common/src/index.ts'),
      '@activepieces/piece-facebook-leads': path.resolve(__dirname, '../../../packages/pieces/community/facebook-leads/src/index.ts'),
      '@activepieces/piece-intercom': path.resolve(__dirname, '../../../packages/pieces/community/intercom/src/index.ts'),
      '@activepieces/piece-slack': path.resolve(__dirname, '../../../packages/pieces/community/slack/src/index.ts'),
      '@activepieces/piece-square': path.resolve(__dirname, '../../../packages/pieces/community/square/src/index.ts'),
      '@activepieces/server-utils': path.resolve(__dirname, '../../../packages/server/utils/src/index.ts'),

    },
  },
})
