export const appName = 'Scira';
// Injected from the CLI's package.json at build time (see next.config.mjs).
// Don't hardcode a version here — it will drift from the published release.
export const appVersion = process.env.NEXT_PUBLIC_APP_VERSION ?? '0.0.0';
export const docsRoute = '/docs';
export const docsImageRoute = '/og/docs';
export const docsContentRoute = '/llms.mdx/docs';

export const gitConfig = {
  user: 'zaidmukaddam',
  repo: 'scira-cli',
  branch: 'main',
};
