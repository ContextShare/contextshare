import { Markdown, markdownHeadings } from '@cdk/markdown';
import { SiteNav } from '@/components/site-nav';
import readme from '../../README.md?raw';

const repository = 'https://github.com/ContextShare/contextshare/blob/main/';
const sections = markdownHeadings(readme).filter(section => section.level === 2);

function Contents() {
  return (
    <nav aria-label="README sections" className="text-sm leading-5">
      <ul className="space-y-0.5 border-l border-slate-200 dark:border-slate-800">
        {sections.map(section => (
          <li key={section.id}>
            <a href={'#' + section.id}
              className="-ml-px block border-l border-transparent py-1.5 pl-3 text-slate-600 hover:border-primary-600 hover:text-primary-700 focus-visible:outline-primary-500 dark:text-slate-400 dark:hover:text-primary-300">
              {section.title}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Build from the repository README so the homepage follows the installed release. */
export default function HomePage() {
  return (
    <main className="min-h-screen bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SiteNav />
      <div className="mx-auto grid max-w-6xl items-start gap-6 px-4 py-6 sm:px-8 lg:grid-cols-[minmax(0,1fr)_14rem] lg:gap-14 lg:py-12">
        {sections.length > 0 && (
          <>
            <details className="min-w-0 rounded-md border border-slate-200 px-3 text-sm lg:hidden dark:border-slate-800">
              <summary className="cursor-pointer py-3 font-medium">On this page</summary>
              <div className="pb-3"><Contents /></div>
            </details>
            <aside className="sticky top-24 col-start-2 row-start-1 hidden max-h-[calc(100dvh-7rem)] overflow-auto lg:block">
              <p className="mb-3 text-sm font-semibold">On this page</p>
              <Contents />
            </aside>
          </>
        )}
        <article className="min-w-0 lg:col-start-1 lg:row-start-1">
          <Markdown text={readme} label="Project README" baseUrl={repository} headingIds softBreaks="space"
            className="leading-7 [&_h1]:mt-0 [&_h1]:scroll-mt-24 [&_h1]:text-4xl [&_h1]:tracking-tight sm:[&_h1]:text-5xl
              [&_h2]:mb-4 [&_h2]:mt-12 [&_h2]:scroll-mt-24 [&_h2]:border-b [&_h2]:border-slate-200 [&_h2]:pb-3 [&_h2]:text-2xl dark:[&_h2]:border-slate-800
              [&_h3]:mb-3 [&_h3]:mt-7 [&_h3]:scroll-mt-24 [&_h3]:text-xl [&_li]:my-2 [&_p]:my-4 [&_pre]:my-4
              [&_table]:w-full [&_td]:align-top [&_th]:px-3 [&_td]:p-3 [&_td:first-child]:min-w-[11rem]" />
        </article>
      </div>
    </main>
  );
}
