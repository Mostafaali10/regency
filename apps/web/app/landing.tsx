'use client';

import { useEffect, useRef, useState } from 'react';
import { SealMark } from './mark';

const resources = [
  { title: 'Product', links: [
    ['How it works', '/#setup'], ['Download', '/download', 'Windows agent'],
    ['MCP endpoint', '/#endpoint'], ['Changelog', 'https://github.com/Mostafaali10/regency/releases'], ['Prompt library', '/#prompts'],
  ] },
  { title: 'Learn', links: [
    ['What is MCP?', '/#endpoint'], ['Example session', '/#session'], ['Connecting Claude', '/#claude'],
    ['Connecting ChatGPT', '/#chatgpt'], ['Gemini CLI', '/#gemini'], ['Grok Build', '/#grok'], ['Security rules', '/#security', 'See what the PC enforces'],
  ] },
  { title: 'Company', links: [
    ['GitHub', 'https://github.com/Mostafaali10/regency'], ['Status', '/api/health'],
    ['Privacy', '/privacy'], ['Terms', '/terms'],
  ] },
];

export function Navigation({ download = false }: { download?: boolean }) {
  const [open, setOpen] = useState(false);
  const [expanded, expand] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const hover = useRef<number | undefined>(undefined);

  function close() {
    window.clearTimeout(hover.current);
    expand(false);
  }

  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!group.current?.contains(event.target as Node)) close();
    }
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.clearTimeout(hover.current);
    };
  }, []);

  return (
    <header className="mast" onKeyDown={event => {
      if (event.key !== 'Escape') return;
      if (expanded) {
        close();
        trigger.current?.focus();
      } else setOpen(false);
    }}>
      <a className="skip" href="#main">Skip to content</a>
      <a className="brand" href="/" aria-label="Regency home"><SealMark id="home" /><span>Regency</span></a>
      <button className="burger" type="button" aria-expanded={open} aria-controls="links" aria-label="Menu" onClick={() => { close(); setOpen(!open); }}><span /><span /></button>
      <nav id="links" aria-label="Main" onClick={event => {
        if ((event.target as Element).closest('a')) { close(); setOpen(false); }
      }}>
        <a href={download ? '/#session' : '#session'}>Demo</a>
        <a href={download ? '/#examples' : '#examples'}>Use cases</a>
        <a href={download ? '/#setup' : '#setup'}>How it works</a>
        <a href={download ? '/#security' : '#security'}>Security</a>
        <a href="/download" aria-current={download ? 'page' : undefined}>Download</a>
        <a href={download ? '/#faq' : '#faq'}>FAQ</a>
        <div ref={group} className="resource-group"
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) close(); }}
          onPointerEnter={event => {
            if (event.pointerType === 'mouse') hover.current = window.setTimeout(() => expand(true), 120);
          }}
          onPointerLeave={() => window.clearTimeout(hover.current)}
          onKeyDown={event => {
            if (!expanded || !['ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(event.key)) return;
            event.preventDefault();
            const links = Array.from(event.currentTarget.querySelectorAll('a'));
            const index = links.indexOf(document.activeElement as HTMLAnchorElement);
            const delta = { ArrowDown: 1, ArrowUp: -1, ArrowLeft: -4, ArrowRight: 4 }[event.key] ?? 1;
            links[index < 0 ? 0 : (index + delta + links.length) % links.length]?.focus();
          }}>
          <button ref={trigger} aria-expanded={expanded} aria-controls="resources" onClick={() => {
            window.clearTimeout(hover.current);
            expand(!expanded);
          }}>Resources <i className="chevron" /></button>
          {expanded && <div id="resources">
            {resources.map(column => <div key={column.title}>
              <strong>{column.title}</strong>
              {column.links.map(([label, href, hint]) => <a key={label} href={href}>{label}{hint && <small>{hint}</small>}</a>)}
            </div>)}
          </div>}
        </div>
      </nav>
      <div className="mast-actions">
        <a href="/join">I have an invitation</a>
        <a href="/signin" className="button">Sign in <span aria-hidden="true">↗</span></a>
      </div>
    </header>
  );
}

export function ConnectionGraphic() {
  const [paused, setPaused] = useState(false);
  return (
    <div className="stage" data-paused={paused}
      onPointerMove={e => {
        if (paused || e.pointerType !== 'mouse' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const box = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty('--shift', ((e.clientX - box.left) / box.width - .5) * 16 + 'px');
        e.currentTarget.style.setProperty('--depth', ((e.clientY - box.top) / box.height - .5) * 14 + 'px');
        e.currentTarget.style.setProperty('--tilt', ((e.clientX - box.left) / box.width - .5) * 12 + 'deg');
        e.currentTarget.style.setProperty('--pitch', (.5 - (e.clientY - box.top) / box.height) * 10 + 'deg');
      }}
      onPointerLeave={e => {
        e.currentTarget.style.removeProperty('--shift');
        e.currentTarget.style.removeProperty('--depth');
        e.currentTarget.style.removeProperty('--tilt');
        e.currentTarget.style.removeProperty('--pitch');
      }}>
      <svg viewBox="0 0 600 480" role="img" aria-label="Your AI client connects through Regency to your Windows PC">
        <defs>
          <pattern id="mesh" width="48" height="28" patternUnits="userSpaceOnUse">
            <path d="M0 0 48 28M0 28 48 0" stroke="#224743" strokeWidth=".6" />
            <circle cx="24" cy="14" r="1.2" fill="#468278" />
          </pattern>
          <radialGradient id="fade"><stop offset=".35" stopColor="white" /><stop offset="1" /></radialGradient>
          <mask id="field"><ellipse cx="300" cy="240" rx="300" ry="240" fill="url(#fade)" /></mask>
          <linearGradient id="glass" x2=".85" y2="1">
            <stop stopColor="#286e66" /><stop offset=".45" stopColor="#102e30" /><stop offset=".8" stopColor="#073a39" /><stop offset="1" stopColor="#4ce1c3" />
          </linearGradient>
          <linearGradient id="rim">
            <stop stopColor="#45897d" /><stop offset=".05" stopColor="#133631" /><stop offset=".48" stopColor="#155951" />
            <stop offset=".5" stopColor="#69fae6" /><stop offset=".53" stopColor="#0d756b" /><stop offset=".96" stopColor="#163433" /><stop offset="1" stopColor="#56b2a5" />
          </linearGradient>
          <filter id="bloom" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="13" /></filter>
          <path id="tile" d="M-135 -10 -17 -78Q0 -88 17 -78L135 -10Q152 0 135 10L17 78Q0 88 -17 78L-135 10Q-152 0 -135 -10Z" />
          <g id="plate" strokeLinejoin="round">
            <path d="M-143 0v15q0 6 8 10l118 68q17 10 34 0l118-68q8-4 8-10V0" fill="url(#rim)" stroke="#428e84" />
            <use href="#tile" fill="url(#glass)" stroke="#8ffbe9" strokeWidth="1.5" />
            <use href="#tile" transform="scale(.91)" stroke="#64d2c0" strokeOpacity=".4" fill="#051d1e" fillOpacity=".55" />
          </g>
          <path id="trace" d="M68 164v49l119 69 113 -65 113 65 119 -69v-49" />
        </defs>
        <rect width="600" height="480" fill="url(#mesh)" mask="url(#field)" />
        <g fill="none" stroke="#205d56" strokeWidth="1.5">
          <use href="#trace" />
          <path d="M44 183v46l230 133v59M556 183v46L326 362v59M300 60v353" strokeDasharray="3 6" />
          <use href="#trace" className="signal" stroke="#72ffe5" strokeWidth="3" strokeLinecap="round" strokeDasharray="14 90" />
        </g>
        <g transform="translate(300 288)">
          <use href="#plate" />
          <use href="#tile" fill="#16fade" filter="url(#bloom)" opacity=".55" />
          <g className="middle-tier">
            <use href="#plate" y="-52" />
            <use href="#tile" y="-57" fill="#30ffda" filter="url(#bloom)" opacity=".5" />
          </g>
          <g className="top-tier tier-depth">
            <use href="#plate" y="-109" />
            <use className="tier-edge" href="#tile" y="-109" fill="none" stroke="#aefff4" strokeDasharray="38 682" strokeWidth="2" />
            <g transform="translate(0 -109) scale(1 .58) rotate(45) translate(-59 -59)">
              <SealMark id="chip" size={118} />
            </g>
          </g>
        </g>
        <g fill="#071616" stroke="#366661">
          <rect x="36" y="99" width="64" height="64" rx="16" />
          <rect x="500" y="99" width="64" height="64" rx="16" />
        </g>
        <path d="M68 110Q69 130 88 131Q69 132 68 152Q67 132 48 131Q67 130 68 110Z" fill="#9affea" />
        <path d="M516 116h15v15h-15zM533 116h15v15h-15zM516 133h15v15h-15zM533 133h15v15h-15z" fill="#9affea" />
        <g textAnchor="middle" fill="#cedfdd" fontSize="16" fontWeight="500">
          <text x="68" y="84">AI client</text>
          <text x="532" y="84">Windows PC</text>
        </g>
      </svg>
      <button type="button" aria-label={paused ? 'Resume animation' : 'Pause animation'} onClick={() => setPaused(!paused)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
          <path d={paused ? 'M4 2v12l9-6z' : 'M4 3h3v10H4zm5 0h3v10H9z'} />
        </svg>
      </button>
    </div>
  );
}

export function Reveal() {
  useEffect(() => {
    function showDetails() {
      const target = document.getElementById(location.hash.slice(1));
      if (target instanceof HTMLDetailsElement) target.open = true;
    }
    showDetails();
    window.addEventListener('hashchange', showDetails);
    return () => window.removeEventListener('hashchange', showDetails);
  }, []);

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
