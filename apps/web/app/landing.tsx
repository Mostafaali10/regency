'use client';

import { useEffect, useState } from 'react';
import { SealMark } from './mark';

export function Navigation() {
  const [open, setOpen] = useState(false);
  return (
    <header className="mast" onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>
      <a className="skip" href="#main">Skip to content</a>
      <a className="brand" href="/" aria-label="Regency home"><SealMark id="home" />Regency</a>
      <button className="burger" type="button" aria-expanded={open} aria-controls="links" aria-label="Menu" onClick={() => setOpen(!open)}><span /><span /></button>
      <nav id="links" aria-label="Main" onClick={() => setOpen(false)}>
        <a href="#setup">How it works</a>
        <a href="/download">Download</a>
        <a href="#faq">FAQ</a>
        <a href="/signin" className="button secondary">Sign in <span aria-hidden="true">↗</span></a>
      </nav>
    </header>
  );
}

export function ApprovalPreview() {
  const [choice, setChoice] = useState('');
  return (
    <div className="stage">
      <svg viewBox="-300 -280 600 560" className="orbit" fill="none" aria-hidden="true">
        <defs>
          <pattern id="dots" width="16" height="16" patternUnits="userSpaceOnUse"><circle r="1" cx="8" cy="8" fill="#fff" opacity=".18" /></pattern>
          <g id="wave" stroke="currentColor" strokeWidth=".75">
            {Array.from({ length: 48 }, (_, i) => (
              <ellipse key={i} rx={254 - i} ry={156 + i} transform={`rotate(${i * 2.3 - 54})`} opacity={0.12 + i / 150} />
            ))}
          </g>
        </defs>
        <circle r="278" fill="url(#dots)" />
        <use href="#wave" transform="rotate(-40)" />
        <circle r="260" stroke="currentColor" opacity=".25" strokeDasharray="3 7" />
        {[[130,-225],[-209,-154],[211,152],[-119,231]].map(([x,y]) => (
          <g key={x} transform={`translate(${x} ${y})`} fill="currentColor"><circle r="10" opacity=".12" /><circle r="3.5" /></g>
        ))}
      </svg>
      <section className="preview" aria-label="Approval preview">
        <div className="preview-bar"><SealMark id="demo" size={24} />Regency<span>Interactive demo</span></div>
        <div className="preview-body">
          <h2 aria-live="polite">{choice || 'Replace this file?'}</h2>
          <p>{choice ? 'This is a preview. No files were changed.' : 'Your AI wants to overwrite an existing file.'}</p>
          <div className="file">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true"><path d="M5 2h9l5 5v15H5z M14 2v6h5 M8 12h8 M8 16h6" /></svg>
            <div>Meeting notes.txt<small>Documents › Project</small></div>
          </div>
          <div className="choices">
            {choice ? <button className="button secondary" onClick={() => setChoice('')}>Try again</button> : <>
              <button className="button secondary" onClick={() => setChoice('Request denied')}>Deny</button>
              <button className="button" onClick={() => setChoice('Approved once')}>Allow once</button>
            </>}
          </div>
        </div>
      </section>
    </div>
  );
}

export function Reveal() {
  useEffect(() => {
    if (!window.IntersectionObserver || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.remove('waiting');
          observer.unobserve(entry.target);
        }
      }
    });
    const sections = document.querySelectorAll('.reveal');
    sections.forEach(section => {
      section.classList.add('waiting');
      observer.observe(section);
    });
    return () => {
      observer.disconnect();
      sections.forEach(section => section.classList.remove('waiting'));
    };
  }, []);
  return (
    <h2 className="heading-2 statement reveal">
      {'Your AI asks. Your PC checks. You decide.'.split(' ').map((word, i) =>
        <span key={i} style={{ transitionDelay: `${i * 65}ms` }}>{word} </span>)}
    </h2>
  );
}
