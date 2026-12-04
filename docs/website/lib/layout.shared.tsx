import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { Logo } from '@/components/logo';
import { REPO_URL, SITE_URL } from './shared';

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <span className='warren-brand'>
          <Logo />
          <span>WarrenDNS</span>
          <span className='warren-brand-tag'>Docs</span>
        </span>
      ),
      url: '/docs/intro',
    },
    githubUrl: REPO_URL,
    themeSwitch: { mode: 'light-dark' },
    links: [
      { text: 'Website', url: SITE_URL, external: true },
      { text: 'Releases', url: `${REPO_URL}/releases`, external: true, active: 'none' },
    ],
  };
}
