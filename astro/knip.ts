// Astro and Vitest discover pages, middleware, tests and setup files.
// The Worker, command-line tools and dynamically selected walkthroughs
// have no static importer in the application.
export default {
  entry: ['src/worker.ts', 'scripts/*.mjs', 'scripts/play-marks/compose.mjs', 'scripts/walkthroughs/*.mjs'],
  project: ['src/**/*.{ts,js,mjs,astro,svelte}', 'test/**/*.ts', 'scripts/**/*.mjs', 'integrations/**/*.mjs', '*.{ts,mjs}'],
  // scripts/lib/browser.mjs resolves a separately installed browser driver.
  ignoreDependencies: ['playwright-core'],
  ignoreBinaries: ['ffmpeg', 'pwsh'],
};
