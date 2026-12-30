'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, useEffect, useState } from 'react';
import { ArrowRight, Link2 } from 'lucide-react';
import { FormPageFrame } from '@/components/page-frame';
import { ErrorBanner, FormHeading, formCard, formIntro, formSubmit } from '@/components/form-card';
import { TextField } from '@/components/form-field';
import { useFormChange } from '@/components/use-form-change';
import { jsonMutation } from '@/lib/client-request';
import { fetchSignedInUser, SignedInUser } from '@/lib/client-auth';

// The code is kept in sessionStorage (not in the login `next` URL) while the
// user signs in, so it never reaches server-side login state.
const PENDING_KEY = 'pcp_pending_claim';
type Claim = { session_id: string; principal: string };

function ClaimForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [user, setUser] = useState<SignedInUser | null>(null);
  const [code, setCode] = useState('');
  const [result, setResult] = useState<Claim | null>(null);
  const { busy: loading, error, submit } = useFormChange<Claim>('/api/v1/claims/redeem', {
    consequence: 'Unable to redeem claim code', moduleProcess: 'identity claims / claim redemption request',
    jsonEndpoint: 'claim endpoint', rejectionCause: 'code was not accepted',
    failureDetail: 'browser could not reach /api/v1/claims/redeem',
  });

  useEffect(() => {
    const fromUrl = searchParams.get('code') || '';
    const pending = sessionStorage.getItem(PENDING_KEY) || '';
    const initial = fromUrl || pending;
    if (fromUrl) {
      // Drop the code from the address bar and history.
      window.history.replaceState(null, '', '/claim');
    }
    fetchSignedInUser().then((current) => {
      if (!current) {
        if (initial) sessionStorage.setItem(PENDING_KEY, initial);
        router.replace('/login?next=/claim');
        return;
      }
      sessionStorage.removeItem(PENDING_KEY);
      setCode(initial);
      setUser(current);
    });
  }, [router, searchParams]);

  async function redeem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submit(() => jsonMutation('POST', { code }), data => {
      setResult({ session_id: data.session_id, principal: data.principal });
      setCode('');
    });
  }

  if (!user) {
    return <div className="text-sm text-slate-500 dark:text-slate-400">Checking sign-in...</div>;
  }

  return (
    <form className={'w-full ' + formCard} onSubmit={redeem}>
      <FormHeading icon={Link2} label="Link an identity" title="Claim a chat session" />
      <p className={formIntro}>
        Signed in as <strong>{user.display_name}</strong>. Redeeming a claim code links that chat identity to this account and gives
        you its session; later sessions from the same identity become yours automatically. Only redeem codes you received in your own
        private chat. Codes work once and expire after 15 minutes.
      </p>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {result && (
        <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
          Linked <code>{result.principal}</code>.{' '}
          <Link className="font-medium underline" href={`/dashboard?session=${encodeURIComponent(result.session_id)}`}>Open the session</Link>
        </div>
      )}
      <TextField label="Claim code" value={code} onValueChange={setCode}
        autoComplete="off" className="font-mono" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" />
      <button
        className={'mt-5 inline-flex items-center gap-2 ' + formSubmit}
        disabled={loading || !code.trim()}
        type="submit"
      >
        {loading ? 'Linking...' : 'Link to my account'} <ArrowRight size={16} />
      </button>
    </form>
  );
}

export default function ClaimPage() {
  return <FormPageFrame loading="Loading..."><ClaimForm /></FormPageFrame>;
}
