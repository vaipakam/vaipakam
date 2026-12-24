import {fileURLToPath} from 'node:url'
import keeper from '../../../keeper/e2e/vitest.config.ts'
import agent from '../../../agent/vitest.config.ts'

// Use the keeper's local deployment redirect, teardown and isolated Anvil nodes.
export default {
  ...keeper,
  resolve: agent.resolve,
  test: {
    ...keeper.test,
    globals: true,
    silent: "passed-only",
    root: fileURLToPath(new URL('../../', import.meta.url)),
    include: ['scripts/services/*.scenario.mjs'],
  },
}
