'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { defaults, type SiteSettings } from '@/lib/site-preferences';

const Preferences = createContext<SiteSettings>(defaults);
export function SitePreferences({value, children}: {value: SiteSettings; children: ReactNode}) {
  return <Preferences.Provider value={value}>{children}</Preferences.Provider>;
}
export const useSitePreferences = () => useContext(Preferences);
