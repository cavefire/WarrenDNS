import { createMDX } from 'fumadocs-mdx/next';

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
  // static files only, scripts/postbuild.mjs moves them to build/ and adds the redirects
  output: 'export',
  reactStrictMode: true,
  images: { unoptimized: true },
  // no generated AGENTS.md in the repo
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default withMDX(config);
