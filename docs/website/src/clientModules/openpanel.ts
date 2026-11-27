import ExecutionEnvironment from '@docusaurus/ExecutionEnvironment';

// not on PR previews or local builds
const TRACKED = ['docs.warrendns.net', 'preview.docs.warrendns.net'];

if (ExecutionEnvironment.canUseDOM && TRACKED.includes(window.location.hostname)) {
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

export {};
