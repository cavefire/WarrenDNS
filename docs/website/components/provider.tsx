'use client';
import { RootProvider } from 'fumadocs-ui/provider/next';
import type { ReactNode } from 'react';
import SearchDialog from './search';
import { VersionsContext, type VersionsInfo } from './versions-context';

export function Provider({ children, versions }: { children: ReactNode; versions: VersionsInfo }) {
  return (
    <VersionsContext value={versions}>
      {/* dark first with light as an option, like warrendns.net */}
      <RootProvider search={{ SearchDialog }} theme={{ defaultTheme: 'dark', enableSystem: false }}>
        {children}
      </RootProvider>
    </VersionsContext>
  );
}
