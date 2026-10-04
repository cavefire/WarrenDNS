import ExecutionEnvironment from '@docusaurus/ExecutionEnvironment';

const REPO = 'https://github.com/cavefire/WarrenDNS';
const RELEASED = 'https://docs.warrendns.net';

function preview(host: string): { what: string; prefix: string } | undefined {
  const pr = host.match(/^preview-(\d+)\./)?.[1];
  if (pr) return { what: `<a href="${REPO}/pull/${pr}">pull request #${pr}</a>`, prefix: `[PR #${pr}] ` };
  if (host.startsWith('preview.')) return { what: `the <a href="${REPO}/tree/main">main branch</a>`, prefix: '[main] ' };
  return undefined;
}

const found = ExecutionEnvironment.canUseDOM ? preview(window.location.hostname) : undefined;

if (found) {
  const bar = document.createElement('div');
  bar.className = 'preview-banner';
  bar.setAttribute('role', 'status');
  bar.innerHTML =
    `<strong>Preview</strong> of ${found.what}, not the released documentation. ` +
    `Released docs: <a href="${RELEASED}">docs.warrendns.net</a>`;
  document.body.prepend(bar);

  // page resets the title on every nav
  const fixTitle = () => {
    if (!document.title.startsWith(found.prefix)) document.title = found.prefix + document.title;
  };
  fixTitle();
  new MutationObserver(fixTitle).observe(document.head, { subtree: true, childList: true, characterData: true });
}
