import { Callout } from 'fumadocs-ui/components/callout';
import { DocsBody, DocsPage, DocsTitle, EditOnGitHub } from 'fumadocs-ui/layouts/docs/page';
import { createRelativeLink } from 'fumadocs-ui/mdx';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getMDXComponents } from '@/components/mdx';
import { EDIT_URL } from '@/lib/shared';
import { source } from '@/lib/source';
import { latest, versionLabel, versionStatus } from '@/lib/versions.mjs';

export default async function Page(props: PageProps<'/docs/[[...slug]]'>) {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const { body: MDX, toc } = await page.data.load();
  const { notice } = versionStatus(page.data.version);

  return (
    <DocsPage toc={toc} full={page.data.full} tableOfContent={{ style: 'clerk' }}>
      {notice && <VersionNotice version={page.data.version} kind={notice} slugs={page.slugs.slice(1)} />}
      <DocsTitle>{page.data.heading}</DocsTitle>
      <DocsBody>
        <MDX components={getMDXComponents({ a: createRelativeLink(source, page) })} />
      </DocsBody>
      <EditOnGitHub href={`${EDIT_URL}/${page.data.file}`} />
    </DocsPage>
  );
}

// the same page in the latest version, if it still exists there
function VersionNotice({ version, kind, slugs }: { version: string; kind: 'old' | 'unreleased'; slugs: string[] }) {
  const there = source.getPage(slugs) ?? source.getPage(['intro']);
  return (
    <Callout type='warning' className='my-0 mb-6'>
      {kind === 'old' ? (
        <>This is the documentation of WarrenDNS {versionLabel(version)}, an older release. </>
      ) : (
        <>This is the documentation of WarrenDNS {versionLabel(version)}, which isn't released as stable yet. </>
      )}
      {there && (
        <>
          The latest release is <Link href={there.url}>{versionLabel(latest)}</Link>.
        </>
      )}
    </Callout>
  );
}

export function generateStaticParams() {
  return source.generateParams();
}

export async function generateMetadata(props: PageProps<'/docs/[[...slug]]'>): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  return {
    title: page.data.title,
    description: page.data.description,
    alternates: { canonical: page.url },
    ...(page.data.version !== latest && { robots: { index: false, follow: true } }),
  };
}
