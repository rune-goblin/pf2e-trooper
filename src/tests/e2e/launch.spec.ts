import { test, expect, moduleId } from 'foundry-test';

const MODULE_ID = moduleId();

// Example smoke spec — paired with the ExampleApp demo and removed by
// `npm run remove-example-files`. It proves the whole e2e path end to end: a real Foundry, the
// module's public API, and the built Svelte window rendering. Model your own specs on it; the
// foundry-testing skill has the conventions.
test.describe('Module launches', () => {
  test('the public API opens the example window', async ({ gmPage }) => {
    await gmPage.evaluate((id) => game.modules.get(id).api.open(), MODULE_ID);
    const win = gmPage.locator(`#${MODULE_ID}-example`);
    await expect(win).toBeVisible();
  });
});
