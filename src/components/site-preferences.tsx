'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { defaults, type SiteSettings } from '@/lib/site-preferences';

import { siteColorStyle } from '@/lib/site-colors';

const saved = 'pcp:settings-saved';
export function applyPreferences(settings: SiteSettings) {
  for (const [name,value] of Object.entries(siteColorStyle(settings))) {
    document.documentElement.style.setProperty(name, String(value));
  }
  window.dispatchEvent(new CustomEvent(saved,{detail:settings}));
}

const Preferences = createContext<SiteSettings>(defaults);
export function SitePreferences({value, children}: {value: SiteSettings; children: ReactNode}) {
  const [current,setCurrent] = useState(value);
  useEffect(()=>{
    const update = (event:Event) => setCurrent((event as CustomEvent<SiteSettings>).detail);
    window.addEventListener(saved,update);
    return ()=>window.removeEventListener(saved,update);
  },[]);
  return <Preferences.Provider value={current}>{children}</Preferences.Provider>;
}
export const useSitePreferences = () => useContext(Preferences);
