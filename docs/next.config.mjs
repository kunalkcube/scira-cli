import { readFileSync } from 'node:fs';
import { createMDX } from 'fumadocs-mdx/next';

// Single source of truth for the displayed version: the CLI package at the repo
// root. Read at build time and inlined, so the docs can't drift from the
// published @scira/cli — bump package.json and a redeploy carries it through.
const cliVersion = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_APP_VERSION: cliVersion,
  },
  redirects: async () => [
    {
      source: '/changelog',
      destination: '/docs/changelog',
      permanent: true,
    },
  ],
};

export default withMDX(config);
