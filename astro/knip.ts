// Astro and Vitest discover pages, middleware, tests and setup files.
// Wrangler supplies the Worker entry point from wrangler.jsonc. Only the
// command-line tools and dynamically selected walkthroughs need listing here.
export default {
  entry: ['cloudflare.config.ts', 'scripts/*.mjs', 'scripts/play-marks/compose.mjs', 'scripts/walkthroughs/*.mjs'],
  project: ['src/**/*.{ts,js,mjs,astro,svelte}', 'test/**/*.ts', 'scripts/**/*.mjs', 'integrations/**/*.mjs', '*.{ts,mjs}'],
  // scripts/lib/browser.mjs resolves a separately installed browser driver.
  ignoreDependencies: ['playwright-core'],
  ignoreBinaries: ['ffmpeg', 'pwsh'],
};
