export function ClientIcon({name}: {name: string}) {
  const logo = name.startsWith('Gemini') ? 'gemini-color' : name.startsWith('Grok') ? 'grok' : name.startsWith('Claude') ? 'claude-color' : name === 'Cursor' ? 'cursor' : name === 'Google' ? 'google-color' : name === 'Antigravity' ? 'google-color' : name === 'Instinct' ? 'instinct' : 'openai';
  return <span className="client-icon" aria-hidden="true" style={{backgroundImage: 'url(/brands/' + logo + '.svg)'}} />;
}

const symbols = [
  'M2 6h8l2 2h10v12H2z M2 11h20',
  'M7 7l-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16',
  'M3 4h18v6H3z M3 14h18v6H3z M6 7h2 M6 17h2',
  'M14 4a6 6 0 0 0-7 7l-5 6 4 4 6-6a6 6 0 0 0 7-8l-4 4-4-4z',
  'M8 8h12v13H8z M16 5V3H3v13h2',
  'M4 4h6v16H4z M14 4h6v16h-6z',
  'M4 5v14l9-7z M16 12h6 M19 9l3 3-3 3',
  'M8 3h8 M10 3v6L4 20h16L14 9V3 M8 14h8',
  'M3 7h7m4 0h7M3 17h11m4 0h3M10 4v6h4V4zM14 14v6h4v-6z',
  'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 6v6l4 2',
  'M12 3 2 21h20z M12 9v6m0 2v2',
  'M4 4h16v16H4z M8 8l8 8m0-8-8 8',
  'M3 4h18v5H3z M5 9v11h14V9 M9 13h6',
  'M4 20v-8h3v8z M11 20V4h3v16z M18 20V8h3v12z',
  'M4 3h16v18H4z M7 8l2 2 3-4 M7 15l2 2 3-4 M14 9h3m-3 7h3',
];

export function Topic({index}: {index:number}) {
  return <svg className="topic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" strokeLinejoin="round"><path d={symbols[index]} /></svg>;
}
