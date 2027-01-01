'use client';

import { useEffect, useRef, useState } from 'react';
import { SealMark } from './mark';
import { ClientIcon, Topic } from './icons';
import { Copy } from './download/copy';

const sessions = [
  { name: 'Files', hint: 'Sort a folder', client: 'ChatGPT', ask: 'Sort my Downloads folder by type.', path: 'Downloads', command: 'Move-Item *.pdf .\\PDF\\', result: '12 PDFs moved into the PDF folder.', count: 12, unit: 'Files moved' },
  { name: 'Code', hint: 'Check a build', client: 'Claude', ask: 'Run the tests for my store project.', path: 'Projects\\Store', command: 'dotnet test', result: '24 tests passed. No failures.', count: 24, unit: 'Tests passed' },
  { name: 'Servers', hint: 'Find a slowdown', client: 'Cursor', ask: 'Check the local API log for timeouts.', path: 'Services\\API', command: 'Select-String timeout api.log', result: '3 timeouts found in the API log.', count: 3, unit: 'Matches' },
  { name: 'Troubleshooting', hint: 'Free up space', client: 'Claude', ask: 'Remove the old build archive.', path: 'Projects\\Store', command: 'Remove-Item old-build.zip', result: '48 MB of disk space freed.', count: 48, unit: 'MB freed' },
];

function usePlayback() {
  const root = useRef<HTMLElement>(null);
  const [playing, setPlaying] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(query.matches);
    sync();
    query.addEventListener('change', sync);
    const observer = new IntersectionObserver(([entry]) => setPlaying(!!entry?.isIntersecting));
    observer.observe(root.current!);
    return () => {
      observer.disconnect();
      query.removeEventListener('change', sync);
    };
  }, []);
  const control = <button className="motion-toggle" type="button" onClick={() => setPaused(!paused)}
    aria-label={paused ? 'Play examples' : 'Pause examples'}>{paused ? '▶' : 'Ⅱ'}</button>;
  return { root, paused, reduced, running: playing && !paused && !reduced, control };
}

export function Session() {
  const { root, running, paused, reduced, control } = usePlayback();
  const [clock, setClock] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setClock(t => (t + 1) % (sessions.length * 220)), 50);
    return () => clearInterval(timer);
  }, [running]);
  const index = Math.floor(clock / 220);
  const item = sessions[index]!;
  const tick = reduced ? 219 : clock % 220;
  const sent = tick >= 42;
  const approved = tick >= 94;
  const executed = tick >= 136;
  const done = tick >= 161;
  const typing = item.ask.slice(0, Math.ceil(item.ask.length * tick / 40));
  const progress = Math.min(1, Math.max(0, (tick - 147) / 14));
  return (
    <section className="chapter reveal" id="session" data-running={running} ref={root}>
      <div className="chapter-head">
        <span className="eyebrow">Interactive preview</span>
        <h2>From chat to your computer</h2>
        <p>Follow a simulated request. Nothing runs on your PC in this demo.</p>
      </div>
      <div className="screens" data-active={sent && !done} key={index}>
        <article className="window" data-lit={!approved || done}>
          <header><b><ClientIcon name={item.client} />{item.client}</b><small>Example session</small></header>
          <div className="inside">
            {sent && <p className="bubble">{item.ask}</p>}
            {tick >= 50 && <div className="calls">
              <div><b>Regency</b><small>3 tool calls</small></div>
              <div>Check folder <span>{tick < 60 ? <i className="spinner" /> : "✓ 84 ms"}</span></div>
              <div>Run command <span>{executed ? '✓ ' + [346,1850,212,458][index] + ' ms' : approved ? <><i className="spinner" /> Running</> : 'Queued'}</span></div>
              {executed && <div>Verify result <span>{done ? '✓ 92 ms' : <><i className="spinner" /> Checking</>}</span></div>}
            </div>}
            {done && <p>{item.result}</p>}
          </div>
          <div className="composer">{sent ? 'Ask your AI…' : typing + '▏'}<span>↑</span></div>
        </article>
        <div className="relay" data-return={executed} data-transfer={sent && !done}><SealMark id="relay" size={40} /></div>
        <article className="window terminal" data-lit={approved && !done}>
          <header><b>›_ Windows PC</b><small>● Online</small></header>
          <div className="inside">
            <code>PS C:\\{item.path}&gt; </code>
            {tick >= 60 && !approved && <div className="permit">
              <small>On this PC · checking the path</small>
              <code>{item.command}</code>
              <span className={tick >= 84 ? 'tap' : ''}>Inside your folders</span>
            </div>}
            {approved && <code><em>{item.command.split(' ')[0]!.slice(0, tick - 94)}</em>{item.command.slice(item.command.indexOf(' '), tick - 94)}{done ? '' : '▏'}</code>}
            {tick >= 125 && <div className="command-output"><code>{['12 matches · *.pdf','Store.Tests · net8.0','api.log · timeout','old-build.zip · 48 MB'][index]}</code></div>}
            {executed && <div className="command-output"><code>{['PDF folder · 12 files','Passed 24 · Failed 0','3 matches · 1 log','Archive removed'][index]}</code></div>}
            {done && <p>✓ {item.result}</p>}
          </div>
          <div className="stats">
            <div><b>{Number(approved)}</b>Started</div>
            <div><b>{Number(executed)}</b>Commands</div>
            <div><b>{Math.round(progress * item.count)}</b>{item.unit}</div>
          </div>
        </article>
      </div>
      <div className="scene-tabs" role="group" aria-label="Choose a session">
        {sessions.map((s, i) => <button key={s.name} aria-pressed={i === index}
          onClick={() => setClock(i * 220 + (paused ? 219 : 0))}>
          <b><Topic index={i} />{s.name}</b><small>{s.hint}</small>
          {i === index && <i style={{transform: 'scaleX(' + tick / 219 + ')'}} />}
        </button>)}
        {control}
      </div>
    </section>
  );
}

const stages = [
  ['Sign in', 'Use your invitation link and continue with Google.'],
  ['Install the agent', 'Download the Windows package, verify its checksum and follow the installation guide.'],
  ['Link your Windows PC', 'Choose Link this PC in the tray, confirm on the computer and approve it in the dashboard.'],
  ['Connect your AI client', 'Add the MCP address and choose your computer and permissions.'],
  ['Start chatting', 'Ask for a list of files in an allowed folder, then follow what ran in the activity list.'],
] as const;

export function Setup() {
  const [active, setActive] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const steps = Array.from(list.current!.children);
    function update() {
      const distance = steps.map(step => Math.abs(step.getBoundingClientRect().top - innerHeight * (innerWidth <= 760 ? .55 : .35)));
      setActive(distance.indexOf(Math.min(...distance)));
    }
    update();
    window.addEventListener('scroll', update, { passive:true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  return (
    <section id="setup" className="chapter">
      <div className="chapter-head reveal"><span className="eyebrow">Setup</span><h2>How it works</h2></div>
      <div className="walk">
        <ol ref={list}>{stages.map(([title, text], i) =>
          <li key={title} aria-current={active === i ? 'step' : undefined}>
            <button onClick={e => e.currentTarget.parentElement?.scrollIntoView({block:'center'})}>
              <small>0{i+1}</small><strong>{title}</strong>
            </button><p>{text}</p>
          </li>)}</ol>
        <div className="window walk-preview">
          <header><b>● ● ●</b><small>Setup preview</small><small>0{active+1} / 05</small></header>
          <div key={active} className="walk-frame">
            <SealMark id="setup" size={46} />
            <h3>{stages[active]![0]}</h3>
            {[
              <div className="mock" key="login">
                <small>Regency · Private beta</small>
                <strong><ClientIcon name="Google" />Continue with Google</strong>
                <a href="/signin">Open sign in →</a>
              </div>,
              <div className="mock" key="agent">
                <strong>↓ Regency · Windows ZIP</strong><i className="download-track" />
                <small className="confirm-step">Verify SHA-256 before installing</small>
                <a href="/download">Get the Windows agent ↓</a>
              </div>,
              <div className="mock" key="pair">
                <strong>Studio PC <span className="connected">● Online</span></strong>
                <strong>Home PC <span className="pair-flow"><span className="pairing"><i className="spinner" /> Linking</span><span className="connected">● Online</span></span></strong>
                <small>Link this PC → Approve in dashboard</small>
              </div>,
              <div className="mock" key="url">
                <strong><ClientIcon name="Claude" />Regency connector</strong>
                <code>https://regencyx.me/mcp</code>
                <small className="confirm-step">Studio PC · Review permissions</small>
              </div>,
              <div className="mock" key="request">
                <p className="bubble">List my project files.</p>
                <small>Studio PC · Project folder</small>
                <strong className="confirm-step"><Topic index={0} />Notes.txt · Brief.pdf</strong>
              </div>,
            ][active]}
          </div>
        </div>
      </div>
    </section>
  );
}

const library = {
  Files: [{icon:0, title:'Inventory documents', text:'List the documents in my project folder.'}, {icon:4, title:'Find duplicate names', text:'Find duplicate filenames in Downloads.'}, {icon:5, title:'Compare reports', text:'Compare the text of my two reports.'}],
  Code: [{icon:6, title:'Trace the startup flow', text:'Explain the entry point of this project.'}, {icon:7, title:'Diagnose a test run', text:'Run the tests and summarize any failures.'}, {icon:8, title:'Review configuration', text:'Compare the two configuration files.'}],
  Logs: [{icon:9, title:'Find timeouts', text:'Look for timeouts in the API log.'}, {icon:10, title:'Group recurring errors', text:'Group the errors in this log by type.'}, {icon:11, title:'Identify a build failure', text:'Find the latest failed build.'}],
  Cleanup: [{icon:12, title:'Review old builds', text:'List old build archives by size.'}, {icon:13, title:'Locate large folders', text:'Show the largest folders in my workspace.'}, {icon:14, title:'Plan an archive', text:'Suggest files I could archive.'}],
};

export function Prompts() {
  const {root, running, control} = usePlayback();
  const [category, choose] = useState<keyof typeof library>('Files');
  const [expanded, expand] = useState(false);
  const groups = Object.keys(library) as (keyof typeof library)[];
  const all = Object.values(library).flat();
  return (
    <>
      <section id="prompts" className="chapter duo reveal">
        <div><span className="eyebrow">Prompt library</span><h2>Try a request</h2>
          <p>Copy an example into your AI client and use a folder you’ve allowed.</p>
          <button className="button secondary" aria-expanded={expanded} onClick={() => expand(!expanded)}>{expanded ? 'Show category' : 'Browse all prompts'}</button>
        </div>
        <div>
          <div className="prompt-tabs">{groups.map((g,i) => <button key={g} aria-pressed={!expanded && category === g} onClick={() => {choose(g); expand(false);}}><Topic index={i} />{g}</button>)}</div>
          {(expanded ? all : library[category]).map(({title,text,icon}) => <div key={text} className="prompt">
            <div className="prompt-info">
              <Topic index={icon} />
              <div><strong className="prompt-title">{title}</strong><small>{text}</small></div>
            </div>
            <Copy value={text} label="Copy prompt" /></div>)}
        </div>
      </section>
      <section ref={root} className="ideas" data-running={running} aria-label="Example requests">
        <h2>What would you ask?</h2>{control}
        {[all.slice(0,6), all.slice(6)].map(row => <div className="ribbon" key={row[0]?.title}>
          {[...row,...row].map((t,i) => <span key={i} aria-hidden={i>=row.length}>{t.text}</span>)}
        </div>)}
      </section>
    </>
  );
}

export function Phone() {
  const { root, running, reduced, control } = usePlayback();
  const [time, setTime] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setTime(t => (t + 1) % 156), 100);
    return () => clearInterval(timer);
  }, [running]);
  const message = 'List my project reports.';
  const tick = reduced ? 155 : time;
  const sent = tick >= 32;
  const followUp = 'Which is newer?';
  const second = tick >= 75;
  const sentAgain = tick >= 96;
  const draft = second ? followUp : message;
  const cursor = second ? tick - 75 : tick;
  const composing = second ? !sentAgain : !sent;
  const key = draft[cursor - 1]?.toUpperCase();
  return (
    <figure ref={root} className="remote-art" aria-label="Simulated mobile conversation" data-running={running}>
      <div className="phone" data-sent={!composing} data-typing={composing && cursor > 4} data-followup={second}>
        <small className="statusbar">9:41 <i /> <span>▂▅▇ 5G ▰</span></small>
        <b><ClientIcon name="Claude" />Project files</b>
        {sent && !second && <p className="bubble">{message}</p>}
        {tick >= 39 && <div className="reply"><small>Studio PC · Regency</small>
          {tick < 54 ? <p><i className="spinner" /> Finding reports</p> :
            <div>{!second && "I found two reports."}<p>▤ April.txt</p><p>▤ May.txt</p></div>}
        </div>}
        {sentAgain && <p className="bubble">{followUp}</p>}
        {tick >= 100 && <div className="reply">{tick < 113 ? <><i className="spinner" /> Checking dates</> : 'May.txt is newer. It was updated on May 28.'}</div>}
        <div className="composer">{!composing ? 'Ask a follow-up' : draft.slice(0,cursor) + '▏'}<span>↑</span></div>
        <div className="keys" aria-hidden="true">{['QWERTYUIOP','ASDFGHJKL','ZXCVBNM',' '].map(row =>
          <div key={row}>{row.split('').map(c => <span key={c} data-hit={c === key}>{c === ' ' ? 'space' : c}</span>)}</div>)}</div>
      </div>
      {['Studio PC','Home PC','Laptop'].map(label => <div className="device-tag" key={label}>
        <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
          <rect x="3" y="4" width="18" height="13" rx="2" /><path d={label === 'Laptop' ? 'M1 20h22' : 'M12 17v4M7 21h10'} />
        </svg>{label}<small>● Online</small></div>)}
      <svg aria-hidden="true" viewBox="0 0 500 500" preserveAspectRatio="none">
        <path d="M55 70V150Q55 170 75 170H200 M450 230V310Q450 330 430 330H300 M55 395V350Q55 330 75 330H190" />
      </svg>
      <figcaption>Example devices {control}</figcaption>
    </figure>
  );
}
