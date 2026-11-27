import fs from 'node:fs';
import { themes as prismThemes } from 'prism-react-renderer';
import type { Config } from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

const released: string[] = fs.existsSync('versions.json')
  ? JSON.parse(fs.readFileSync('versions.json', 'utf8'))
  : [];
const semver = (v: string) => v.split(/[.-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
const newestFirst = (a: string, b: string) => {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    // 1.0.0 > 1.0.0-rc.1
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    if (x[i] !== y[i]) return x[i] < y[i] ? 1 : -1;
  }
  return 0;
};
const versions = [...released].sort(newestFirst);
const prerelease = (v: string) => v.includes('-');
const releaseChannel = process.env.DOCS_CHANNEL === 'release' && versions.length > 0;
const latest = releaseChannel ? (versions.find((v) => !prerelease(v)) ?? versions[0]) : 'current';

const config: Config = {
  title: 'WarrenDNS',
  tagline: 'Clustered DNS server for local networks with own zones, ad blocking and a web UI.',
  favicon: 'img/logo.svg',

  future: {
    v4: true,
  },

  url: 'https://docs.warrendns.net',
  baseUrl: '/',

  organizationName: 'cavefire',
  projectName: 'WarrenDNS',

  onBrokenLinks: 'throw',
  markdown: {
    hooks: {
      onBrokenMarkdownLinks: 'throw',
    },
  },

  clientModules: ['./src/clientModules/preview.ts', './src/clientModules/openpanel.ts'],

  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  plugins: [
    [
      '@docusaurus/plugin-client-redirects',
      {
        redirects: [
          { from: '/docs/dns-over-tls', to: '/docs/guides/dns-over-tls' },
          { from: '/docs/override-zones', to: '/docs/guides/override-zones' },
          { from: '/docs/importing-zones', to: '/docs/guides/zones-and-records' },
        ],
        // web UI links /docs/<version>/..., newest release lives at /docs/ so redirect those
        createRedirects: (path: string) => {
          if (!releaseChannel || !/^\/docs(\/|$)/.test(path)) return undefined;
          const first = path.split('/')[2];
          if (first && versions.includes(first)) return undefined;
          return `/docs/${latest}${path.slice('/docs'.length)}`;
        },
      },
    ],
  ],

  presets: [
    [
      'classic',
      {
        docs: {
          sidebarPath: './sidebars.ts',
          editUrl: 'https://github.com/cavefire/WarrenDNS/tree/main/docs/website/',
          lastVersion: latest,
          onlyIncludeVersions: releaseChannel ? versions : undefined,
          versions: {
            current: { label: 'Next (main)', ...(latest === 'current' ? {} : { path: 'next' }) },
            ...Object.fromEntries(
              versions.map((v) => [
                v,
                {
                  label: prerelease(v) ? `${v} (pre-release)` : v,
                  ...(v === latest || !releaseChannel ? { banner: 'none' as const } : {}),
                },
              ]),
            ),
          },
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],

  themeConfig: {
    image: 'img/banner.png',
    colorMode: {
      respectPrefersColorScheme: true,
    },
    navbar: {
      title: 'WarrenDNS',
      logo: {
        alt: 'WarrenDNS logo',
        src: 'img/logo.svg',
      },
      items: [
        {
          type: 'docSidebar',
          sidebarId: 'docs',
          position: 'left',
          label: 'Docs',
        },
        ...(versions.length ? [{ type: 'docsVersionDropdown', position: 'right' } as const] : []),
        {
          href: 'https://github.com/cavefire/WarrenDNS/releases',
          label: 'Releases',
          position: 'right',
        },
        {
          href: 'https://github.com/cavefire/WarrenDNS',
          label: 'GitHub',
          position: 'right',
        },
      ],
    },
    footer: {
      style: 'light',
      links: [
        {
          title: 'Docs',
          items: [
            { label: 'Introduction', to: '/docs/intro' },
            { label: 'Installation', to: '/docs/installation/docker' },
            { label: 'Configuration', to: '/docs/configuration' },
          ],
        },
        {
          title: 'Project',
          items: [
            { label: 'GitHub', href: 'https://github.com/cavefire/WarrenDNS' },
            { label: 'Releases', href: 'https://github.com/cavefire/WarrenDNS/releases' },
          ],
        },
      ],
      copyright: `WarrenDNS, MIT licensed. Built with Docusaurus.`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ['bash', 'ini'],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
