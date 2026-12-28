'use client';

import { useState } from 'react';

export function Copy({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('Copied');
    } catch {
      setStatus('Select the text to copy manually');
    }
  }
  return (
    <button type="button" className="copy" onClick={copy} onBlur={() => setStatus('')} aria-live="polite">
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="7" y="7" width="10" height="11" rx="2" /><path d="M4 13H3V3h9v1" />
      </svg>
      {status || label}
    </button>
  );
}
