export function ClientIcon({name}: {name: string}) {
  const logo = name === 'Gemini' ? 'gemini-color' : name === 'Grok' ? 'grok' : name.startsWith('Claude') ? 'claude-color' : name === 'Cursor' ? 'cursor' : name === 'Google' ? 'google-color' : 'openai';
  return <span className="client-icon" aria-hidden="true" style={{backgroundImage: 'url(/brands/' + logo + '.svg)'}} />;
}

const symbols = [
  'M2 6h8l2 2h10v12H2z M2 11h20',
  'M7 7l-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16',
  'M3 4h18v6H3z M3 14h18v6H3z M6 7h2 M6 17h2',
  'M14 4a6 6 0 0 0-7 7l-5 6 4 4 6-6a6 6 0 0 0 7-8l-4 4-4-4z',
];

export function Topic({index}: {index:number}) {
  return <svg className="topic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" strokeLinejoin="round"><path d={symbols[index]} /></svg>;
}
