import { getSlugs, loader, update, type VirtualFile } from 'fumadocs-core/source';
import { metaSchema, pageSchema } from 'fumadocs-core/source/schema';
import { defineDocs } from 'fumadocs-mdx/macro';
import { z } from 'zod';
import { built, versionDir, versionLabel, versionPrefix, versionStatus } from './versions.mjs';

// content/docs is the current version, content/versions/<v> the snapshots of the releases
const content = defineDocs({
  dir: 'content',
  docs: {
    schema: pageSchema.extend({
      // shorter name for the sidebar and the browser tab, the title is the heading of the page
      navTitle: z.string().optional(),
    }),
  },
  meta: { schema: metaSchema },
});

type Files = ReturnType<typeof content.toFumadocsSource>['files'];
type PageFile = Extract<Files[number], { type: 'page' }>;
type MetaFile = Extract<Files[number], { type: 'meta' }>;
type VersionedPageData = PageFile['data'] & {
  /** the heading of the page, `title` is the name in the sidebar */
  heading: string;
  version: string;
  /** path in docs/website, for "Edit on GitHub" */
  file: string;
};

function inVersion(version: string, path: string): string | undefined {
  const dir = `${versionDir(version)}/`;
  return path.startsWith(dir) ? path.slice(dir.length) : undefined;
}

// Every version becomes a root folder of one page tree (the version menu of the sidebar), with explicit slugs: the
// version at /docs/ has none of its own
const versioned = update(content.toFumadocsSource())
  .files<VersionedPageData, MetaFile['data']>((files) =>
    built.flatMap((version) =>
      files.flatMap((file): VirtualFile<{ pageData: VersionedPageData; metaData: MetaFile['data'] }>[] => {
        const rest = inVersion(version, file.path);
        if (rest === undefined) return [];
        const path = `${version}/${rest}`;

        if (file.type === 'meta') {
          if (rest !== 'meta.json') return [{ ...file, path }];
          const data = { ...file.data, title: versionLabel(version), description: versionStatus(version).description, root: true };
          return [{ ...file, path, data }];
        }
        const title = file.data.title ?? rest;
        return [
          {
            type: 'page',
            path,
            absolutePath: file.absolutePath,
            slugs: [...versionPrefix(version), ...getSlugs(rest)],
            // the page tree names pages by title
            data: { ...file.data, title: file.data.navTitle ?? title, heading: title, version, file: `content/${file.path}` },
          },
        ];
      }),
    ),
  )
  .build();

export const source = loader({
  baseUrl: '/docs',
  source: versioned,
});

export type DocPage = NonNullable<ReturnType<typeof source.getPage>>;
