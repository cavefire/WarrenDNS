'use client';
import { usePathname } from 'next/navigation';
import { createContext, use } from 'react';

export type VersionsInfo = { latest: string; built: string[] };

export const VersionsContext = createContext<VersionsInfo>({ latest: 'current', built: ['current'] });

/** the version of the page you are on: /docs/<version>/..., or the one at /docs/ */
export function useCurrentVersion(): string {
  const { latest, built } = use(VersionsContext);
  const first = usePathname().split('/')[2];
  return first && first !== latest && built.includes(first) ? first : latest;
}
