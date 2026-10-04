import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  docs: [
    'intro',
    {
      type: 'category',
      label: 'Getting started',
      collapsed: false,
      items: [
        {
          type: 'category',
          label: 'Installation',
          collapsed: false,
          items: ['installation/packages', 'installation/docker', 'installation/docker-compose', 'installation/from-source'],
        },
        'setup-wizard',
        'first-steps',
      ],
    },
    {
      type: 'category',
      label: 'Using WarrenDNS',
      collapsed: false,
      items: [
        'guides/zones-and-records',
        'guides/override-zones',
        'guides/upstreams-and-forwarding',
        'guides/filtering',
        'guides/query-log-and-lookup',
        'guides/nodes-and-protocols',
        'guides/dns-over-tls',
      ],
    },
    {
      type: 'category',
      label: 'Operations',
      collapsed: false,
      items: ['clustering', 'updates', 'users-and-access', 'backup-and-restore', 'active-directory', 'troubleshooting'],
    },
    {
      type: 'category',
      label: 'Reference',
      collapsed: false,
      items: ['configuration', 'api', 'telemetry', 'development'],
    },
  ],
};

export default sidebars;
