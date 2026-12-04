import { createFromSource } from 'fumadocs-core/search/server';
import { source } from '@/lib/source';

export const revalidate = false;

// one static index for every version, tagged with it: the search dialog searches the version you read
export const { staticGET: GET } = createFromSource(source, {
  language: 'english',
  async buildIndex(page) {
    const { structuredData } = await page.data.load();
    return {
      id: page.url,
      title: page.data.heading,
      description: page.data.description,
      url: page.url,
      tag: page.data.version,
      structuredData,
    };
  },
});
