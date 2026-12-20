import type { Metadata } from 'next';
import { ThemeProvider } from '@/components/theme-provider';
import { SiteFooter } from '@/components/site-footer';
import { readSiteSettings } from '@/lib/site-settings';
import { defaults } from '@/lib/site-preferences';
import { siteColorStyle } from '@/lib/site-colors';
import { SitePreferences } from '@/components/site-preferences';
import './globals.css';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'ContextShare',
  description: 'Connect AI sessions to projects, tasks, shared context and approval requests in ContextShare.',
};

const themeScript = `
(function () {
  try {
    var theme = localStorage.getItem('pcp_theme') || 'system';
    var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    var resolved = theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;
    document.documentElement.classList.toggle('dark', resolved === 'dark');
    document.documentElement.dataset.theme = theme;
  } catch (error) {}
})();`;

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Setup and recovery must still be accessible before migrations run.
  const preferences = await readSiteSettings().catch(() => defaults);
  return (
    <html lang="en" style={siteColorStyle(preferences)} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="flex min-h-[100dvh] flex-col">
        <ThemeProvider>
          <SitePreferences value={preferences}>
          <div className="pcp-page min-w-0 flex-1">{children}</div>
          <SiteFooter />
          </SitePreferences>
        </ThemeProvider>
      </body>
    </html>
  );
}
