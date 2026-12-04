'use client';
import { useEffect } from 'react';
import { REPO_URL } from '@/lib/shared';

const RELEASED = 'https://docs.warrendns.net';
// page statistics: not on PR previews or local builds
const TRACKED = ['docs.warrendns.net', 'preview.docs.warrendns.net'];

function preview(host: string): { what: string; prefix: string } | undefined {
  const pr = host.match(/^preview-(\d+)\./)?.[1];
  if (pr) return { what: `<a href="${REPO_URL}/pull/${pr}">pull request #${pr}</a>`, prefix: `[PR #${pr}] ` };
  if (host.startsWith('preview.')) return { what: `the <a href="${REPO_URL}/tree/main">main branch</a>`, prefix: '[main] ' };
  return undefined;
}

// the preview banner and OpenPanel, both depend on the host the page is served from
export function SiteScripts() {
  useEffect(() => {
    const host = window.location.hostname;

    if (TRACKED.includes(host)) {
      import('@openpanel/web').then(
        ({ OpenPanel }) =>
          new OpenPanel({
            apiUrl: 'https://opapi.cavefire.net',
            clientId: '3d93dbf4-e75b-40e4-abe1-5e02aa54a438',
            trackScreenViews: true,
            trackOutgoingLinks: true,
            trackAttributes: true,
          }),
      );
    }

    const found = preview(host);
    if (!found || document.querySelector('.preview-banner')) return;
    const bar = document.createElement('div');
    bar.className = 'preview-banner';
    bar.setAttribute('role', 'status');
    bar.innerHTML = `<strong>Preview</strong> of ${found.what}, not the released documentation. Released docs: <a href="${RELEASED}">docs.warrendns.net</a>`;
    document.body.prepend(bar);

    // the page resets the title on every navigation
    const fixTitle = () => {
      if (!document.title.startsWith(found.prefix)) document.title = found.prefix + document.title;
    };
    fixTitle();
    const observer = new MutationObserver(fixTitle);
    observer.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, []);

  return null;
}
