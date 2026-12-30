import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './table.css';

const suitLabel = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const suitIcon = { c: '♣', d: '♦', h: '♥', s: '♠' };
const poses = { glance: 'Checking cards', tap: 'Tapping the felt', count: 'Counting chips', lean: 'Leaning back' };
const blank = { summary: null, events: [] };
const int = new Intl.NumberFormat();
const number = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero', maximumFractionDigits: 1 });

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || 'Table is unavailable.');
  return result;
}

function Card({ card, down = false }) {
  if (down) return <span className="card back" aria-label="Face down card"><i /></span>;
  if (!card) return <span className="card empty" aria-hidden="true" />;
  const [rank, suit] = card;
  const display = rank === 'T' ? '10' : rank;
  return <span className={'card face ' + ('hd'.includes(suit) ? 'red' : '')}
    aria-label={display + ' of ' + suitLabel[suit]}>
    <span className="rank">{display}</span><span className="suit">{suitIcon[suit]}</span>
  </span>;
}

function Avatars({ event }) {
  const actingAction = event?.kind === 'gesture' ? event.action : null;
  return [0, 1].map((seat) => {
    const gesture = actingAction?.seat === seat && poses[actingAction.gesture] ? actingAction.gesture : '';
    const style = (seat === 0 ? 'left' : 'right') + (gesture ? ' poses ' + gesture : '');
    return <div key={seat} aria-hidden="true" className={'avatar ' + style}><div /></div>;
  });
}

function Table({ summary, event, revealed, live }) {
  const table = event?.table;
  const { assignment = [0, 1] } = event ?? {};
  const gesture = event?.kind === 'gesture' ? event.action : null;
  const action = event?.kind === 'action' ? event.action : null;
  const amount = action?.paid ?? 0;
  const winningSeats = table?.result?.winners ?? [];

  return <section className="arena" aria-label="Poker table">
    <Avatars event={event} />
    <div className="room-caption">NO-LIMIT HOLD’EM <span>·</span> PLAY CHIPS</div>
    <div className="pot-label">Pot <strong>{int.format(table?.pot ?? 0)}</strong></div>
    <div className="board" aria-label="Community cards">
      {Array.from({ length: 5 }, (_, i) => <Card key={i} card={table?.board[i]} />)}
    </div>
    {[0, 1].map((seat) => {
      const player = summary?.players[assignment[seat]];
      const actor = live && event?.seq === summary?.lastEvent ? summary?.actor : table?.actor;
      const active = actor === seat && event?.kind !== 'finish';
      const cards = revealed?.[seat] ?? table?.revealed?.[seat];
      const position = seat === 0 ? 'left' : 'right';
      return <div key={seat} className={'seat ' + position}>
        <div className={'seat-name ' + (active ? 'active' : '') + (winningSeats.includes(seat) ? ' winner' : '')}>
          <strong title={player?.label}>{player?.label ?? 'Seat ' + (seat + 1)}</strong>
          <span>{table ? int.format(table.stacks[seat]) + ' chips' : 'Open seat'}
            {table && table.button === seat && <b className="button-marker" aria-label="Dealer button">D</b>}
          </span>
        </div>
        {gesture?.seat === seat && <div className="visible-gesture" role="status">{poses[gesture.gesture]}</div>}
        {live && summary?.inflight && active && !gesture && <div className="player-thinking">Thinking</div>}
        <div className="chips" aria-hidden="true"><i /><i /><i /></div>
        <div className={'hole-cards' + (action?.seat === seat && action.move === 'fold' ? ' fold' : '')}>
          {[0, 1].map((_, i) => <Card key={i} card={cards?.[i]} down={!cards} />)}
        </div>
        {action?.seat === seat && amount > 0 && <span key={event.seq} className="chip-motion">{amount}</span>}
      </div>;
    })}
    {event?.kind === 'finish' && <div className="hand-result" role="status">{event.text}</div>}
    {!table && <div className="ready-table">Ready to deal</div>}
  </section>;
}

function Benchmark({ summary, onExport }) {
  const stats = summary?.benchmark;
  return <section className="panel benchmark">
    <h2>Benchmark</h2>
    <p className="note">{summary?.mode === 'tells' ? 'Poker + Tells' : 'Poker'} <span>·</span> {stats?.pairs ?? 0} completed pairs</p>
    <table>
      <thead><tr><th scope="col">Model</th><th scope="col">Hands</th><th scope="col">bb/100</th></tr></thead>
      <tbody>{[0, 1].map((id) => {
        const stat = stats?.rows[id];
        const score = stat?.bbPer100;
        return <tr key={id}>
          <th scope="row" title={summary?.players[id]?.label}>{summary?.players[id]?.label ?? 'Seat ' + (id + 1)}</th>
          <td>{stat?.hands ?? 0}</td>
          <td className={score === null || score === undefined || score === 0 ? '' : score > 0 ? 'positive' : 'negative'}>
            {score === null || score === undefined ? '—' : number.format(score)}
          </td>
        </tr>;
      })}</tbody>
    </table>
    <p className="note" title="Estimated score range from the variation across completed paired deals">
      {stats?.rows[0]?.interval95 ? '95% range · ' + stats.rows[0].interval95.map((v) => number.format(v)).join(' to ') + ' (first model)'
        : '95% range unavailable until paired scores show variation.'}
    </p>
    {stats && <dl className="faults">{stats.rows.map((row, i) => <div key={i}>
      <dt>{summary.players[i].label}</dt>
      <dd>{row.invalid} invalid · {row.timeouts} timeouts · {row.providerErrors} provider errors
        {row.avgMs !== null && ' · ' + (row.avgMs / 1000).toFixed(1) + 's/decision'}
      </dd>
    </div>)}</dl>}
    {summary && <button className="secondary small" onClick={onExport}>Export results</button>}
  </section>;
}

function MatchPanel({ catalog, pcOnline, onPair, onStart, authorized, onUnlock, onClose, busy, fault }) {
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [key, setKey] = useState('');
  const [mode, setMode] = useState('tells');
  const [pairs, setPairs] = useState(2);
  const [pair, setPair] = useState(null);
  const [copied, setCopied] = useState('');
  const dialog = useRef(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const a = catalog.some((model) => model.id === first) ? first : catalog[0]?.id ?? '';
  const b = catalog.some((model) => model.id === second) ? second : catalog.find((model) => model.id !== a)?.id ?? '';
  const usesApi = catalog.some((model) => [a, b].includes(model.id) && model.model);
  return <dialog ref={dialog} onCancel={onClose} className="match-dialog">
    <div className="dialog-title"><h2>Set up a match</h2><button className="secondary small" onClick={onClose}>Close</button></div>
    {!authorized ? <form onSubmit={(e) => { e.preventDefault(); onUnlock(key); }}>
      <label>Controller key
        <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" autoFocus required />
      </label>
      <p className="note">The controller key is stored on the hosting VM.</p>
      <button className="primary" disabled={busy}>Unlock controls</button>
    </form> : <form onSubmit={(e) => { e.preventDefault(); onStart(a, b, mode, Number(pairs)); }}>
      <section className="pc-controls" aria-label="Player PC">
        <div className="pc-heading">
          <h3>Player PC</h3>
          <span className={pcOnline ? 'positive' : 'note'}>{pcOnline ? 'Connected' : 'Offline'}</span>
        </div>
        <p className="note">Choose OpenAI, Claude, Grok, Gemini, or local Ollama in the connector on your PC.</p>
        <div className="pc-buttons">
          <a href="/downloads/model-poker-runner.mjs" download>Download connector</a>
          <button className="secondary small" type="button" disabled={busy} onClick={async () => {
            const invitation = await onPair();
            if (invitation) { setPair(invitation); setCopied(''); }
          }}>{pcOnline ? 'Get a new pairing code' : 'Get pairing code'}</button>
        </div>
        <div className="pc-pairing">
          <p className="note">Run this in PowerShell from the download folder with Node.js 24 or newer. Enter API keys in the connector when prompted.</p>
          <pre><code>{'node .\\model-poker-runner.mjs ' + window.location.origin}</code></pre>
          {pair && <>
            <p className="note">Paste this code into the connector after choosing your models. The code expires in five minutes.</p>
            <div className="pc-code">
              <code>{pair.code}</code>
              <button className="quiet small" type="button" onClick={async () => {
                try {
                  await navigator.clipboard.writeText(pair.code);
                  setCopied('Copied');
                } catch {
                  setCopied('Select and copy the code.');
                }
              }}>Copy code</button>
              <span className="note" role="status">{copied}</span>
            </div>
          </>}
        </div>
      </section>
      <div className="form-grid">
        <label>First player<select value={a} onChange={(e) => setFirst(e.target.value)}>
          {catalog.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
        </select></label>
        <label>Second player<select value={b} onChange={(e) => setSecond(e.target.value)}>
          {catalog.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
        </select></label>
        <label>Mode<select value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="tells">Poker + Tells</option><option value="poker">Poker</option>
        </select></label>
        <label>Deal pairs<input type="number" min="1" max="50" required value={pairs} onChange={(e) => setPairs(e.target.value)} /></label>
      </div>
      <p className="note">Each deal is played in both seat assignments. In Poker + Tells, the models can observe each other’s gestures.</p>
      {usesApi && <p className="note">API play sends each model its own cards and the public table state. Your providers may charge per decision.</p>}
      {pcOnline && catalog.length < 2 && <p className="note">Waiting for playable models.</p>}
      <button className="primary" disabled={!pcOnline || !a || !b || a === b || busy}>Run match</button>
    </form>}
    {fault && <p className="notice" role="alert">{fault}</p>}
  </dialog>;
}

function App() {
  const [current, setCurrent] = useState(blank);
  const [catalog, setCatalog] = useState([]);
  const [pcOnline, setPcOnline] = useState(false);
  const [archive, setArchive] = useState([]);
  const [selected, setSelected] = useState(null);
  const [saved, setSaved] = useState(null);
  const [open, setOpen] = useState(false);
  const [fault, setFault] = useState('');
  const [networkError, setNetworkError] = useState('');
  const [busy, setBusy] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [replay, setReplay] = useState(false);
  const [autoReplay, setAutoReplay] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [privateHands, setPrivateHands] = useState([]);
  const [frame, setFrame] = useState(0);
  const [liveSeq, setLiveSeq] = useState(0);
  const currentRef = useRef(blank);
  const secret = useRef('');
  const completedRef = useRef('');
  const liveRef = useRef({});

  useEffect(() => {
    let active = true;
    let timer;
    async function poll() {
      try {
        const before = currentRef.current;
        const params = new URLSearchParams({ match: before.summary?.id ?? '', after: String(before.events.length) });
        const next = await fetchJson('/api/state?' + params);
        if (!active) return;
        const prev = currentRef.current;
        if (next.summary?.id === before.summary?.id && prev.summary?.id === before.summary?.id) {
          next.events = [...prev.events.slice(0, before.events.length), ...next.events];
        }
        if (prev.summary?.id !== next.summary?.id) {
          setReplay(false); setAutoReplay(false); setReveal(false); setPrivateHands([]);
          setLiveSeq(next.summary?.status === 'complete' ? next.events.length : Math.min(next.events.length, 1));
        }
        currentRef.current = next;
        setCurrent(next);
        setNetworkError('');
        if (next.summary?.status === 'complete' && !next.summary.inflight && completedRef.current !== next.summary.id) {
          completedRef.current = next.summary.id;
          fetchJson('/api/history').then(({ archive: rows }) => {
            if (active) setArchive(rows);
          }).catch(() => {});
        }
      } catch {
        if (active) setNetworkError('Connection lost. Reconnecting to the table…');
      } finally {
        if (active) timer = setTimeout(poll, 575);
      }
    }
    function updateCatalog() {
      fetchJson('/api/models').then(({ models, pcOnline }) => {
        if (active) {
          setCatalog(models);
          setPcOnline(Boolean(pcOnline));
        }
      }).catch(() => { if (active) setPcOnline(false); });
    }
    poll();
    updateCatalog();
    const repeat = setInterval(updateCatalog, 2500);
    fetchJson('/api/history').then(({ archive: rows }) => { if (active) setArchive(rows); }).catch(() => {});
    return () => { active = false; clearTimeout(timer); clearInterval(repeat); };
  }, []);

  useEffect(() => {
    liveRef.current = { size: current.events.length };
  }, [current.events.length]);
  useEffect(() => {
    const timer = setInterval(() => {
      setLiveSeq((seq) => seq < liveRef.current.size ? seq + 1 : seq);
    }, 370);
    return () => clearInterval(timer);
  }, []);

  const displayed = selected ? saved : current;
  const { summary, events } = displayed ?? blank;
  const isReplay = replay || Boolean(selected);
  const live = !isReplay;
  const activeFrame = live ? Math.max(0, liveSeq - 1) : Math.min(frame, events.length - 1);
  const shown = events[activeFrame];
  const shownHand = shown?.hand ?? 0;
  const log = events.slice(0, activeFrame + 1).filter((event) => event.hand === shownHand).slice(-7);
  const handOptions = [...new Set(events.map((event) => event.hand))];
  const paired = shownHand > 0 && (summary?.benchmark.pairs ?? 0) >= Math.ceil(shownHand / 2);
  const revealed = reveal && isReplay && paired
    ? privateHands.find((hand) => hand.number === Math.ceil(shownHand / 2) * 2)?.holes : null;
  const currentStatus = current.summary?.status;
  const running = ['running', 'stepping'].includes(currentStatus);
  const canResume = current.summary && !['complete', 'interrupted'].includes(currentStatus);
  const matchLabel = summary?.status === 'complete' ? 'Match complete' :
    summary?.status === 'interrupted' ? 'Saved replay' :
    summary?.status === 'error' ? 'Match stopped' : running ? 'Watching live' : summary ? 'Match paused' : 'Awaiting match';

  useEffect(() => {
    if (!autoReplay || !events.length) return;
    const interval = setTimeout(() => {
      if (frame >= events.length - 1) setAutoReplay(false);
      else setFrame(frame + 1);
    }, 680);
    return () => clearTimeout(interval);
  }, [autoReplay, frame, events.length]);

  async function send(command, fields = {}, token = secret.current) {
    setBusy(true); setFault('');
    try {
      const result = await fetchJson('/api/control', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Poker-Key': token },
        body: JSON.stringify({ command, ...fields }),
      });
      if (command === 'start') {
        setSelected(null); setSaved(null); setReplay(false); setAutoReplay(false); setOpen(false);
      } else if (command === 'run' || command === 'step') {
        setSelected(null); setSaved(null); setReplay(false); setAutoReplay(false);
      }
      return result;
    } catch (error) {
      setFault(error.message);
      if (error.message === 'Enter the controller key.') { setAuthorized(false); setOpen(true); }
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function unlock(value) {
    if (await send('unlock', {}, value)) { secret.current = value; setAuthorized(true); }
  }

  function control(command) {
    if (!authorized || ((command === 'run' || command === 'step') && !canResume)) {
      setFault(''); setOpen(true); return;
    }
    send(command);
  }

  async function chooseMatch(id) {
    setAutoReplay(false); setReveal(false); setPrivateHands([]); setFault('');
    if (!id) { setSelected(null); setSaved(null); setReplay(false); return; }
    try {
      const result = await fetchJson('/api/export?match=' + encodeURIComponent(id));
      setSaved(result); setSelected(id); setFrame(0); setPrivateHands(result.hands);
    } catch (error) { setFault(error.message); }
  }

  async function toggleReveal() {
    if (reveal) return setReveal(false);
    if (!selected) {
      try {
        const result = await fetchJson('/api/export?match=' + encodeURIComponent(summary.id));
        setPrivateHands(result.hands);
      } catch (error) { setFault(error.message); return; }
    }
    setReveal(true);
  }

  function playReplay() {
    if (autoReplay) { setAutoReplay(false); return; }
    if (!isReplay || frame >= events.length - 1) setFrame(0);
    setReplay(true); setAutoReplay(true);
  }

  return <div className="app">
    <header className="header">
      <div className="brand"><h1>Model <span>Poker</span></h1><span className="mode-label">Spectator mode</span></div>
      <div className="header-actions">
        <button className="secondary" onClick={() => control('step')} disabled={busy || running || current.summary?.inflight}>Step</button>
        <button className="primary" onClick={() => control(running ? 'pause' : 'run')} disabled={busy || (!running && current.summary?.inflight)}>
          {running ? 'Pause match' : 'Run match'}
        </button>
      </div>
    </header>
    <main className="layout" aria-label="Spectator room">
      <div className="feed-bar">
        <span className={'indicator' + (running && live ? ' active' : '')} aria-hidden="true" />
        <span>{isReplay ? 'Replay' : matchLabel}</span>
        <span className="feed-divider" />
        <span className="paired-label">{summary ? Math.min(summary.finished, summary.pairs * 2) + ' of ' + summary.pairs * 2 + ' hands' : 'Two players · Blinds 1 / 2'}</span>
        <button className="quiet" onClick={() => { setFault(''); setOpen(true); }}>New match</button>
      </div>
      <div className="video-column">
        <Table summary={summary} event={shown} revealed={revealed} live={live} />
        <div className="transport" aria-label="Replay controls">
          <select value={shownHand || ''} aria-label="Go to hand" disabled={!events.length} onChange={(e) => {
            setReplay(true); setAutoReplay(false); setReveal(false);
            setFrame(events.findIndex((event) => event.hand === Number(e.target.value)));
          }}>
            {!handOptions.length && <option value="">Hand —</option>}
            {handOptions.map((hand) => <option key={hand} value={hand}>Hand {hand}</option>)}
          </select>
          <span className="street-label">{shown?.table.street ?? 'Preflop'}</span>
          <button className="secondary small" disabled={!events.length} onClick={playReplay}>{autoReplay ? 'Pause replay' : '▶ Replay'}</button>
          <input type="range" aria-label="Replay step" min="0" max={Math.max(1, events.length - 1)}
            value={Math.max(0, activeFrame)} disabled={events.length < 2} onChange={(e) => {
              setReplay(true); setAutoReplay(false); setFrame(Number(e.target.value));
            }} />
          <span className="frame-label">{events.length ? activeFrame + 1 : 0} / {events.length}</span>
          {isReplay && <button className="quiet small" onClick={() => chooseMatch('')}>Return to table</button>}
        </div>
        <div className="replay-tools">
          <label>Saved matches <select value={selected ?? ''} onChange={(e) => chooseMatch(e.target.value)}>
            <option value="">Current table</option>
            {archive.filter((row) => row.id !== current.summary?.id).map((row) => <option key={row.id} value={row.id}>
              {new Date(row.startedAt).toLocaleString()} · {row.players.map((player) => player.label).join(' vs ')}
            </option>)}
          </select></label>
          <button className="quiet small" disabled={!isReplay || !paired} onClick={toggleReveal}>
            {reveal ? 'Hide hole cards' : 'Reveal hole cards'}
          </button>
        </div>
        {(networkError || (!open && fault) || summary?.storageFault) && <p className="notice" role="alert">
          {networkError || (!open && fault) || 'The VM could not save this match. Download it before restarting.'}
        </p>}
      </div>
      <aside className="side">
        <section className="panel hand-log">
          <h2>Hand log</h2>
          {log.length ? <ol aria-live="polite" aria-relevant="additions">{log.map((entry) =>
            <li key={entry.seq} className={entry.kind}><span>{String(entry.seq).padStart(2, '0')}</span>{entry.text}</li>)}
          </ol> : <p className="note">The action will appear here when a match starts.</p>}
        </section>
        <Benchmark summary={summary} onExport={() => {
          window.location.assign('/api/export?match=' + encodeURIComponent(summary.id));
        }} />
      </aside>
    </main>
    {open && <MatchPanel catalog={catalog} pcOnline={pcOnline}
      authorized={authorized} onUnlock={unlock} onPair={() => send('pair-code')}
      onStart={(a, b, mode, pairs) => send('start', { players: [a, b], mode, pairs, run: true })}
      onClose={() => setOpen(false)} busy={busy} fault={fault} />}
  </div>;
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
