import { defineFoundryConfig } from 'foundry-test';

// A PF2e module tests in a pf2e world: global setup fails if the server runs another system.
process.env.TEST_WORLD ??= 'pf2e-test';
process.env.TEST_SYSTEM ??= 'pf2e';

// Specs drive the built dist/; `npm run test:e2e` rebuilds it first.
export default defineFoundryConfig({ testDir: './src/tests/e2e' });
