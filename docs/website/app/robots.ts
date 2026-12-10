import type { MetadataRoute } from 'next';
import { DOCS_URL } from '@/lib/shared';
import { releaseChannel } from '@/lib/versions.mjs';

export const dynamic = 'force-static';

export default function robots(): MetadataRoute.Robots {
  if (!releaseChannel) return { rules: { userAgent: '*', disallow: '/' } };
  return {
    rules: { userAgent: '*', allow: '/' },
    sitemap: `${DOCS_URL}/sitemap.xml`,
  };
}
