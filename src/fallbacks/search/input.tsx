'use client';
import { control } from '@cdk/styles';

export const engineLabel = '';
export const limitedHint = 'Showing a sample. Narrow your search for more specific matches.';

export function SearchAll(_props: {query: string; close: () => void}) {
  return null;
}

/** Always allow filtering the titles already loaded into the dashboard. */
export function SessionSearch({query, label, onQueryChange}: {
  query: string; label: string; onQueryChange: (query: string) => void;
}) {
  return <input type="search" value={query} maxLength={500}
    aria-label={label} placeholder={label} autoComplete="off"
    onChange={event => onQueryChange(event.target.value)} className={control + ' w-full'} />;
}
