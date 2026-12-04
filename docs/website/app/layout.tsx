import '@fontsource-variable/hanken-grotesk';
import '@fontsource-variable/jetbrains-mono';
import './global.css';
import type { Metadata, Viewport } from 'next';
import { Provider } from '@/components/provider';
import { SiteScripts } from '@/components/site-scripts';
import { DOCS_URL, description } from '@/lib/shared';
import { built, latest } from '@/lib/versions.mjs';

export const metadata: Metadata = {
  metadataBase: new URL(DOCS_URL),
  title: { default: 'WarrenDNS documentation', template: '%s | WarrenDNS' },
  description,
  icons: { icon: '/img/logo.svg' },
  openGraph: { siteName: 'WarrenDNS', images: '/img/banner.png' },
  twitter: { card: 'summary_large_image' },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#151414' },
    { media: '(prefers-color-scheme: light)', color: '#fffbf5' },
  ],
};

export default function Layout({ children }: LayoutProps<'/'>) {
  return (
    <html lang='en' suppressHydrationWarning>
      <body className='flex min-h-screen flex-col'>
        <Provider versions={{ latest, built }}>{children}</Provider>
        <SiteScripts />
      </body>
    </html>
  );
}
