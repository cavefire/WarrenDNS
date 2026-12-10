import type { MetadataRoute } from 'next';
import { DOCS_URL } from '@/lib/shared';
import { source } from '@/lib/source';
import { latest } from '@/lib/versions.mjs';

export const dynamic = 'force-static';

export default function sitemap(): MetadataRoute.Sitemap {
  return source
    .getPages()
    .filter((page) => page.data.version === latest)
    .map((page) => ({ url: `${DOCS_URL}${page.url}` }))
    .sort((a, b) => a.url.localeCompare(b.url));
}
