import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { Chess } from 'https://esm.sh/chess.js@1';
import { BOT_LEVELS, pickBotMove } from './bot.js';
import { PUZZLES } from './puzzles.js';

const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.CHESS_CONFIG;
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const app = document.getElementById('app');
const who = document.getElementById('who');

const FILES = 'abcdefgh';
// Filled glyphs for black, outlined glyphs for white. The \uFE0E tells phones to
// draw them as plain text, not as colored emoji (which made every pawn look black).
const BLACK_GLYPH = { k: '\u265A\uFE0E', q: '\u265B\uFE0E', r: '\u265C\uFE0E', b: '\u265D\uFE0E', n: '\u265E\uFE0E', p: '\u265F\uFE0E' };
const WHITE_GLYPH = { k: '\u2654\uFE0E', q: '\u2655\uFE0E', r: '\u2656\uFE0E', b: '\u2657\uFE0E', n: '\u2658\uFE0E', p: '\u2659\uFE0E' };
const PIECE_ICONS = {
  king: '\u265A\uFE0E', queen: '\u265B\uFE0E', rook: '\u265C\uFE0E',
  bishop: '\u265D\uFE0E', knight: '\u265E\uFE0E', pawn: '\u265F\uFE0E'
};
const AVATAR_COLORS = {
  green: '#2f3b2f', blue: '#1f4e79', red: '#7a1f1f', gold: '#8a6d1d', purple: '#4b2e6b', gray: '#4a4a4a'
};
const GAME_COLS =
  '*, white:profiles!games_white_id_fkey(display_name, avatar_key), black:profiles!games_black_id_fkey(display_name, avatar_key)';
const NONE_DAYS = 7;
const GAME_OPTIONS = [
  { value: 'clock:300', label: '5 minutes each (clock)' },
  { value: 'clock:600', label: '10 minutes each (clock)' },
  { value: 'clock:900', label: '15 minutes each (clock)' },
  { value: 'clock:1800', label: '30 minutes each (clock)' },
  { value: 'move:300', label: '5 minutes per move' },
  { value: 'move:3600', label: '1 hour per move' },
  { value: 'move:86400', label: '1 day per move' },
  { value: 'move:259200', label: '3 days per move' },
  { value: 'none:0', label: 'Unlimited (forfeit after 7 days without a move)' }
];
const REASON_TEXT = { inactivity: 'no move for 7 days', time: 'time ran out' };

let me = null;        // your row in profiles
let game = null;      // the game on screen
let channel = null;   // realtime subscription for that game
let selected = null;  // square you picked up, e.g. 'e2'
let flipped = false;  // show the board from black's side
let ticker = null;    // updates the clocks once a second
let viewPly = null;   // null = live position; a number = looking back at that point in the game

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtDate = ms => new Date(ms).toLocaleString(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
});

function avatarHtml(key, size = 36) {
  const [piece = 'king', color = 'green'] = String(key || 'king|green').split('|');
  return `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.6)}px;background:${AVATAR_COLORS[color] ?? AVATAR_COLORS.green}">${PIECE_ICONS[piece] ?? PIECE_ICONS.king}</span>`;
}

const nameOf = p => p?.display_name ?? 'Player';

const myColor = g => (g.white_id === me.id ? 'w' : g.black_id === me.id ? 'b' : null);
const opponentOf = g => (myColor(g) === 'w' ? g.black : g.white);
const oppColor = g => (myColor(g) === 'w' ? 'b' : 'w');
// The name shown for one side. A computer opponent shows its level name.
const sideName = (g, color) => (g.is_bot && color === 'b'
  ? BOT_LEVELS[g.bot_level]?.name ?? 'Computer'
  : nameOf(color === 'w' ? g.white : g.black));

function moveLabel(seconds) {
  if (seconds >= 86400) {
    const d = seconds / 86400;
    return `${d} day${d === 1 ? '' : 's'}`;
  }
  if (seconds >= 3600) return `${seconds / 3600} hour${seconds === 3600 ? '' : 's'}`;
  return `${seconds / 60} min`;
}

function gameTypeLabel(g) {
  if (g.time_mode === 'clock') return `${g.base_ms / 60000} min each`;
  if (g.time_mode === 'move') return `${moveLabel(g.move_seconds)} per move`;
  return 'No clock, 7-day rule';
}

// The moment the player to move must act by (move timer and no-clock games).
function deadlineMs(g) {
  const start = Date.parse(g.last_move_at);
  return g.time_mode === 'move' ? start + g.move_seconds * 1000 : start + NONE_DAYS * 864e5;
}

// Time left on each clock. Only the player to move is running.
function clockLeft(g, now = Date.now()) {
  const turn = g.fen.split(' ')[1];
  const elapsed = g.status === 'active' ? now - Date.parse(g.last_move_at) : 0;
  return {
    w: g.white_left_ms - (turn === 'w' ? elapsed : 0),
    b: g.black_left_ms - (turn === 'b' ? elapsed : 0)
  };
}

function fmtClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function resultText(g) {
  if (g.result === 'draw') return `Draw (${g.reason})`;
  return `${sideName(g, g.result === 'white' ? 'w' : 'b')} won (${REASON_TEXT[g.reason] ?? g.reason})`;
}

function goGame(id) {
  const h = `#game/${id}`;
  if (location.hash === h) openGame(id);
  else location.hash = h;
}

// ---------- sign in and routing ----------
sb.auth.onAuthStateChange(async (event, session) => {
  if (event === 'TOKEN_REFRESHED') return;

  if (!session) {
    leaveGame();
    me = null;
    who.innerHTML = '';
    return renderSignIn();
  }

  let { data: profile, error } = await sb.from('profiles').select('*').eq('id', session.user.id).single();
  if (error) {
    app.innerHTML = `<div class="card">Could not load your profile: ${esc(error.message)}</div>`;
    return;
  }

  const guestName = localStorage.getItem('guestName');
  if (profile.is_guest && guestName && !profile.nickname_set) {
    localStorage.removeItem('guestName');
    const { error: nickError } = await sb.rpc('set_nickname', { p_name: guestName });
    if (nickError) alert(nickError.message);
    const { data: refreshed } = await sb.from('profiles').select('*').eq('id', profile.id).single();
    if (refreshed) profile = refreshed;
  }

  if (!profile.nickname_set) return renderNicknameScreen();
  me = profile;
  renderHeader();
  route();
});

function renderHeader() {
  who.innerHTML = `${avatarHtml(me.avatar_key, 28)} <span>${esc(me.display_name)}${me.is_guest ? ' (guest)' : ''}</span>`
    + ` &middot; <a href="#profile">Profile</a> &middot; <a href="#" id="signout">Sign out</a>`;
  document.getElementById('signout').onclick = e => { e.preventDefault(); sb.auth.signOut(); };
}

function renderNicknameScreen() {
  who.innerHTML = '<a href="#" id="signout">Sign out</a>';
  document.getElementById('signout').onclick = e => { e.preventDefault(); sb.auth.signOut(); };

  app.innerHTML = `
    <section class="card">
      <h2>Choose a nickname</h2>
      <p>This is the name other players see instead of your real name. It must be 2 to 20 characters and not already taken.</p>
      <div class="row">
        <input id="nick" maxlength="20" placeholder="Nickname" style="text-transform:none">
        <button id="save-nick">Save</button>
      </div>
    </section>`;

  document.getElementById('save-nick').onclick = async () => {
    const name = document.getElementById('nick').value.trim();
    if (name.length < 2) return alert('Nicknames need at least 2 characters.');
    const { error } = await sb.rpc('set_nickname', { p_name: name });
    if (error) return alert(error.message);
    location.reload();
  };
}

function renderSignIn() {
  const j = location.hash.match(/^#join\/([A-Za-z0-9]{6})$/i);
  if (j) localStorage.setItem('pendingJoin', j[1]); // remember an invite across sign-in

  app.innerHTML = `
    <section class="card">
      <h2>Welcome</h2>
      <p>Sign in with your Google account to keep your scores. You choose a nickname, so your real name stays hidden.</p>
      <button id="google">Sign in with Google</button>
    </section>
    <section class="card">
      <h2>Play as a guest</h2>
      <p>No account needed. Guest games appear in the game log, but guests are not on the scoreboard.</p>
      <div class="row">
        <input id="guest-name" placeholder="Your name" maxlength="30" style="text-transform:none">
        <button id="guest" class="secondary">Play as guest</button>
      </div>
    </section>`;

  document.getElementById('guest').onclick = async () => {
    const name = document.getElementById('guest-name').value.trim();
    if (!name) return alert('Enter a name first.');
    localStorage.setItem('guestName', name);
    const { error } = await sb.auth.signInAnonymously();
    if (error) alert(error.message);
  };
  document.getElementById('google').onclick = () => sb.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: location.origin + location.pathname }
  });
}

function route() {
  if (!me) return;
  const join = location.hash.match(/^#join\/([A-Za-z0-9]{6})$/i);
  const code = join?.[1] ?? localStorage.getItem('pendingJoin');
  localStorage.removeItem('pendingJoin');
  if (join) history.replaceState(null, '', location.pathname);
  if (code) return joinGame(code);

  if (location.hash === '#profile') return renderProfile();
  if (location.hash === '#puzzle') return renderPuzzle();

  const open = location.hash.match(/^#game\/([0-9a-f-]{36})$/i);
  if (open) return openGame(open[1]);
  return renderLobby();
}

window.addEventListener('hashchange', route);

// ---------- profile ----------
function renderProfile() {
  leaveGame();
  const [curPiece, curColor] = String(me.avatar_key || 'king|green').split('|');
  const pick = { piece: curPiece, color: curColor };

  app.innerHTML = `
    <section class="card">
      <h2>Your profile</h2>
      <div class="row" style="justify-content:center" id="preview"></div>

      <h3 style="margin-top:14px">Nickname</h3>
      <p>Other players see this name instead of your real name. Use 2 to 20 characters.</p>
      <div class="row">
        <input id="nick" maxlength="20" value="${esc(me.display_name)}" style="text-transform:none">
        <button id="save-nick">Save name</button>
      </div>
    </section>

    <section class="card">
      <h3>Your icon</h3>
      <p>Pick a piece and a color.</p>
      <div class="choices" id="pieces">
        ${Object.keys(PIECE_ICONS).map(p => `<button class="choice" data-piece="${p}">${PIECE_ICONS[p]}</button>`).join('')}
      </div>
      <div class="choices" id="colors">
        ${Object.keys(AVATAR_COLORS).map(c => `<button class="swatch" data-color="${c}" style="background:${AVATAR_COLORS[c]}" aria-label="${c}"></button>`).join('')}
      </div>
      <div class="row" style="margin-top:12px">
        <button id="save-icon">Save icon</button>
        <a href="#">Back to lobby</a>
      </div>
    </section>`;

  const refreshPreview = () => {
    document.getElementById('preview').innerHTML = avatarHtml(`${pick.piece}|${pick.color}`, 96);
    document.querySelectorAll('#pieces .choice').forEach(b => b.classList.toggle('on', b.dataset.piece === pick.piece));
    document.querySelectorAll('#colors .swatch').forEach(b => b.classList.toggle('on', b.dataset.color === pick.color));
  };
  refreshPreview();

  document.querySelectorAll('#pieces .choice').forEach(b => {
    b.onclick = () => { pick.piece = b.dataset.piece; refreshPreview(); };
  });
  document.querySelectorAll('#colors .swatch').forEach(b => {
    b.onclick = () => { pick.color = b.dataset.color; refreshPreview(); };
  });

  document.getElementById('save-icon').onclick = async () => {
    const key = `${pick.piece}|${pick.color}`;
    const { error } = await sb.from('profiles').update({ avatar_key: key }).eq('id', me.id);
    if (error) return alert(error.message);
    me.avatar_key = key;
    renderHeader();
    alert('Icon saved.');
  };

  document.getElementById('save-nick').onclick = async () => {
    const name = document.getElementById('nick').value.trim();
    const { error } = await sb.rpc('set_nickname', { p_name: name });
    if (error) return alert(error.message);
    me.display_name = name;
    renderHeader();
    alert('Nickname saved.');
  };
}

// ---------- lobby ----------
async function renderLobby() {
  leaveGame();
  app.innerHTML = '<p>Loading...</p>';

  const [gamesRes, boardRes] = await Promise.all([
    sb.from('games').select(GAME_COLS).order('created_at', { ascending: false }).limit(100),
    sb.from('scoreboard').select('*').order('wins', { ascending: false })
  ]);
  const err = gamesRes.error || boardRes.error;
  if (err) {
    app.innerHTML = `<div class="card">Could not load: ${esc(err.message)}</div>`;
    return;
  }

  const games = gamesRes.data;
  const board = boardRes.data;
  const active = games.filter(g => g.status !== 'finished');
  const finished = games.filter(g => g.status === 'finished');
  const optionHtml = GAME_OPTIONS.map(o => `<option value="${o.value}">${esc(o.label)}</option>`).join('');

  const turnLabel = g => {
    if (g.status === 'waiting') return `Waiting for an opponent (code ${esc(g.code)})`;
    const mine = myColor(g);
    const timing = g.time_mode === 'clock'
      ? `Clock: ${fmtClock(clockLeft(g)[mine === 'w' ? 'w' : 'b'])}`
      : `Due ${esc(fmtDate(deadlineMs(g)))}`;
    return g.fen.split(' ')[1] === mine
      ? `<b>Your move.</b> ${timing}`
      : `Waiting on ${esc(sideName(g, oppColor(g)))}. ${g.time_mode === 'clock' ? '' : timing}`;
  };

  app.innerHTML = `
    <section class="card">
      <h2>Scoreboard</h2>
      <table>
        <tr><th>Player</th><th>Rating</th><th>W</th><th>L</th><th>D</th></tr>
        ${board.map(p => `<tr><td><span class="row" style="gap:6px;flex-wrap:nowrap">${avatarHtml(p.avatar_key, 24)} ${esc(p.display_name)}</span></td><td>${p.rating}</td><td>${p.wins}</td><td>${p.losses}</td><td>${p.draws}</td></tr>`).join('')}
      </table>
    </section>

    <section class="card">
      <h2>Start a game</h2>
      <select id="opponent">
        <option value="0">Another player (invite code)</option>
        <option value="1">Computer: Beginner</option>
        <option value="2">Computer: Intermediate</option>
        <option value="3">Computer: Advanced</option>
      </select>
      <select id="game-type">${optionHtml}</select>
      <div class="row" style="margin-top:10px"><button id="new">Create game</button></div>
    </section>

    <section class="card">
      <h2>Puzzles</h2>
      <p>Find the best move in each position. Your results are saved to your account.</p>
      <div class="row"><a href="#puzzle">Open puzzles</a></div>
    </section>

    <section class="card">
      <h2>Join a game</h2>
      <div class="row">
        <input id="code" placeholder="Invite code" maxlength="6" autocomplete="off">
        <button id="join" class="secondary">Join</button>
      </div>
    </section>

    <section class="card">
      <h2>Active games</h2>
      ${active.length
        ? active.map(g => `<p><a href="#game/${g.id}">${g.status === 'waiting' ? 'Open game' : 'vs ' + esc(sideName(g, oppColor(g)))}</a> &middot; ${esc(gameTypeLabel(g))}<br>${turnLabel(g)}</p>`).join('')
        : '<p>No active games.</p>'}
    </section>

    <section class="card">
      <h2>Game log</h2>
      ${finished.length
        ? finished.map(g => `<p>${esc(fmtDate(Date.parse(g.finished_at)))}: ${esc(sideName(g, 'w'))} vs ${esc(sideName(g, 'b'))} &middot; ${esc(gameTypeLabel(g))}<br>${esc(resultText(g))}</p>`).join('')
        : '<p>No finished games yet.</p>'}
    </section>`;

  document.getElementById('new').onclick = newGame;
  document.getElementById('join').onclick = () => joinGame(document.getElementById('code').value.trim());
}

async function newGame() {
  const [mode, seconds] = document.getElementById('game-type').value.split(':');
  const botLevel = Number(document.getElementById('opponent').value) || 0;
  const { data, error } = await sb.rpc('create_game', {
    p_mode: mode, p_seconds: Number(seconds) || null, p_bot_level: botLevel
  });
  if (error) return alert(error.message);
  goGame(data);
}

async function joinGame(code) {
  if (!/^[A-Za-z0-9]{6}$/.test(code)) {
    alert('Invite codes are 6 letters or numbers.');
    return renderLobby();
  }
  const { data, error } = await sb.rpc('join_game', { p_code: code.toUpperCase() });
  if (error) {
    alert(error.message);
    return renderLobby();
  }
  goGame(data);
}

// ---------- game screen ----------
async function openGame(id) {
  leaveGame();
  app.innerHTML = '<p>Loading game...</p>';

  const { data, error } = await sb.from('games').select(GAME_COLS).eq('id', id).single();
  if (error || !data) {
    app.innerHTML = `<div class="card">That game is not available. <a href="#">Back to lobby</a></div>`;
    return;
  }

  game = data;
  flipped = game.black_id === me.id;
  selected = null;
  viewPly = null;

  channel = sb.channel(`game-${id}`)
    .on('postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'games', filter: `id=eq.${id}` },
      () => refresh())
    .subscribe();

  ticker = setInterval(tickClocks, 500);
  drawGame();
}

async function refresh() {
  if (!game) return;
  const id = game.id;
  const { data } = await sb.from('games').select(GAME_COLS).eq('id', id).single();
  if (data && game && game.id === id) {
    game = data;
    drawGame();
  }
}

function tickClocks() {
  if (!game || game.status !== 'active' || game.time_mode !== 'clock') return;
  const left = clockLeft(game);
  const w = document.getElementById('clock-w');
  const b = document.getElementById('clock-b');
  if (w) w.textContent = fmtClock(left.w);
  if (b) b.textContent = fmtClock(left.b);
}

function leaveGame() {
  if (channel) sb.removeChannel(channel);
  if (ticker) clearInterval(ticker);
  channel = null;
  ticker = null;
  game = null;
  selected = null;
  viewPly = null;
}

function drawGame() {
  if (!game) return;
  const g = game;
  const hist = historyOf(g);
  const total = hist.san.length;
  const viewing = viewPly !== null;
  const live = new Chess(g.fen);                                  // the real game position
  const chess = new Chess(viewing ? hist.fens[viewPly] : g.fen); // what is on screen
  const mine = myColor(g);
  const canMove = !viewing && g.status === 'active' && mine && live.turn() === mine;
  const targets = canMove && selected
    ? chess.moves({ square: selected, verbose: true }).map(m => m.to)
    : [];

  // The move that produced the position on screen: where the piece left and where it landed.
  const shown = viewing ? viewPly : total;
  const last = shown > 0 ? hist.moves[shown - 1] : null;

  const cells = boardCells(chess, { last, selected, targets, flip: flipped });

  const players = { w: g.white, b: g.black };
  const left = clockLeft(g);
  const playerRow = color => {
    const p = players[color];
    const running = g.status === 'active' && live.turn() === color;
    const clock = g.time_mode === 'clock' && g.status !== 'waiting'
      ? `<span id="clock-${color}" class="clock${running ? ' running' : ''}">${fmtClock(left[color])}</span>`
      : '';
    const who = p
      ? `<span class="player">${avatarHtml(p.avatar_key, 30)}<span>${esc(nameOf(p))}</span></span>`
      : g.is_bot && color === 'b'
        ? `<span class="player">${avatarHtml('knight|gray', 30)}<span>${esc(sideName(g, 'b'))}</span></span>`
        : '<span class="player"><span class="avatar empty" style="width:30px;height:30px"></span><span>Waiting...</span></span>';
    return `${who}${clock}`;
  };
  const top = flipped ? 'w' : 'b';
  const bottom = flipped ? 'b' : 'w';

  let status;
  if (g.status === 'waiting') {
    status = `Waiting for an opponent. Share the invite link or code <b>${esc(g.code)}</b>.`;
  } else if (g.status === 'finished') {
    status = `Game over: ${esc(resultText(g))}.`;
  } else {
    const toMove = sideName(g, chess.turn());
    const check = chess.inCheck() ? ' Check!' : '';
    const timing = g.time_mode === 'clock'
      ? ''
      : ` Must move by ${esc(fmtDate(deadlineMs(g)))} or forfeit.`;
    status = `${esc(toMove)} to move${canMove ? ' (your turn)' : ''}.${check}${timing}`;
  }

  const inviteUrl = `${location.origin}${location.pathname}#join/${g.code}`;

  app.innerHTML = `
    <div class="card">
      <p class="status">${status}</p>
      <div class="players">${playerRow(top)}</div>
      <div class="board">${cells}</div>
      ${replayHtml(total, viewing)}
      <div class="players">${playerRow(bottom)}</div>
      <p class="meta">${esc(gameTypeLabel(g))} &middot; Code ${esc(g.code)}</p>
      <div class="row">
        ${g.status === 'active' ? '<button id="resign" class="secondary">Resign</button>' : ''}
        ${g.status === 'waiting' ? '<button id="copy" class="secondary">Copy invite link</button>' : ''}
        <a href="#">Back to lobby</a>
      </div>
    </div>
    ${movesHtml(hist, viewing ? viewPly : total)}`;

  document.querySelectorAll('.sq').forEach(el => {
    el.onclick = () => onSquare(el.dataset.sq);
  });
  wireReplay(total);
  const resign = document.getElementById('resign');
  if (resign) resign.onclick = resignGame;
  const copy = document.getElementById('copy');
  if (copy) copy.onclick = () => navigator.clipboard.writeText(inviteUrl)
    .then(() => alert('Invite link copied. Send it to your family member.'));
}

// Draws the 64 squares. `last` highlights the move on screen and `selected`/`targets` show a pick.
function boardCells(chess, { last = null, selected = null, targets = [], flip = false } = {}) {
  const board = chess.board();
  let cells = '';
  for (let vr = 0; vr < 8; vr++) {
    for (let vc = 0; vc < 8; vc++) {
      const r = flip ? 7 - vr : vr;   // board row 0 is rank 8
      const c = flip ? 7 - vc : vc;
      const sq = FILES[c] + (8 - r);
      const p = board[r][c];
      const dark = (c + r) % 2 === 1;
      const cls = ['sq', dark ? 'dark' : 'light',
        sq === selected ? 'sel' : '',
        last && sq === last.from ? 'last-from' : '',
        last && sq === last.to ? 'last-to' : '',
        targets.includes(sq) ? 'target' : ''].join(' ');
      const glyph = p ? `<span class="piece ${p.color === 'w' ? 'pw' : 'pb'}">${p.color === 'w' ? WHITE_GLYPH[p.type] : BLACK_GLYPH[p.type]}</span>` : '';
      cells += `<div class="${cls}" data-sq="${sq}">${glyph}</div>`;
    }
  }
  return cells;
}

// Every position in the game, so the board can step back and forward through them.
function historyOf(g) {
  const replay = new Chess();
  try { if (g.pgn) replay.loadPgn(g.pgn); } catch { /* show what we can */ }
  const moves = replay.history({ verbose: true });   // includes from and to squares
  const san = moves.map(m => m.san);
  const walk = new Chess();
  const fens = [walk.fen()];
  for (const move of san) {
    walk.move(move);
    fens.push(walk.fen());
  }
  return { san, fens, moves };
}

// Numbered moves. Click any move to jump to it. The one on screen is highlighted.
function movesHtml(hist, current) {
  if (!hist.san.length) return '<div class="card"><h3>Moves</h3><p>No moves yet.</p></div>';
  const cell = (ply, text) =>
    `<span class="ply${ply === current ? ' on' : ''}" data-ply="${ply}">${esc(text)}</span>`;
  const lines = [];
  for (let i = 0; i < hist.san.length; i += 2) {
    const black = hist.san[i + 1] ? ` ${cell(i + 2, hist.san[i + 1])}` : '';
    lines.push(`${i / 2 + 1}. ${cell(i + 1, hist.san[i])}${black}`);
  }
  return `<div class="card"><h3>Moves</h3><p class="moves-list">${lines.join('<br>')}</p></div>`;
}

function replayHtml(total, viewing) {
  const label = viewing ? `After move ${viewPly} of ${total}` : 'Live';
  return `<div class="row replay">
        <button class="secondary" id="ply-start">Start</button>
        <button class="secondary" id="ply-back">Back</button>
        <button class="secondary" id="ply-fwd">Forward</button>
        <button class="secondary" id="ply-live">Latest</button>
        <span class="meta">${label}</span>
      </div>`;
}

function wireReplay(total) {
  const go = ply => {
    viewPly = ply === total ? null : ply;
    drawGame();
  };
  document.getElementById('ply-start').onclick = () => go(0);
  document.getElementById('ply-back').onclick = () => go(Math.max(0, (viewPly ?? total) - 1));
  document.getElementById('ply-fwd').onclick = () => { if (viewPly !== null) go(viewPly + 1); };
  document.getElementById('ply-live').onclick = () => go(total);
  document.querySelectorAll('.ply').forEach(el => {
    el.onclick = () => go(Number(el.dataset.ply));
  });
}

async function onSquare(sq) {
  const g = game;
  if (!g || g.status !== 'active' || viewPly !== null) return;  // looking back: no moves

  const chess = new Chess(g.fen);
  const mine = myColor(g);
  if (chess.turn() !== mine) return;  // not your turn: just look

  if (selected && selected !== sq) {
    const legal = chess.moves({ square: selected, verbose: true }).some(m => m.to === sq);
    if (legal) return makeMove(selected, sq);
  }

  const p = chess.get(sq);
  selected = p && p.color === mine && selected !== sq ? sq : null;
  drawGame();
}

// Result of the game if it has ended in this position, else nulls.
function gameEnd(chess) {
  if (!chess.isGameOver()) return { result: null, reason: null };
  if (chess.isCheckmate()) {
    return { result: chess.turn() === 'w' ? 'black' : 'white', reason: 'checkmate' };  // side to move is mated
  }
  return {
    result: 'draw',
    reason: chess.isStalemate() ? 'stalemate'
      : chess.isThreefoldRepetition() ? 'threefold repetition'
      : chess.isInsufficientMaterial() ? 'insufficient material'
      : '50-move rule'
  };
}

async function makeMove(from, to) {
  const g = game;
  const chess = new Chess(g.fen);
  const piece = chess.get(from);
  const promotion = piece?.type === 'p' && (to[1] === '8' || to[1] === '1') ? 'q' : undefined;

  let move = null;
  try { move = chess.move({ from, to, promotion }); } catch { move = null; }
  if (!move) {
    selected = null;
    return drawGame();
  }

  let { result, reason } = gameEnd(chess);

  // In a computer game, the computer replies straight away and both moves are saved together.
  if (!result && g.is_bot) {
    const status = document.querySelector('.status');
    if (status) status.textContent = 'Computer is thinking...';
    await new Promise(r => setTimeout(r, 30));  // let the screen update first
    const reply = pickBotMove(chess.fen(), g.bot_level);
    if (reply) chess.move(reply);
    ({ result, reason } = gameEnd(chess));
  }

  const fen = chess.fen();
  const pgn = chess.pgn();
  selected = null;

  const { data: outcome, error } = await sb.rpc('submit_move', {
    p_game: g.id, p_fen: fen, p_pgn: pgn, p_result: result, p_reason: reason
  });
  if (error) {
    alert(error.message);
    return refresh();
  }
  if (outcome === 'timeout') {
    alert('Time ran out. Your opponent wins.');
    return refresh();
  }

  const now = new Date().toISOString();
  game = {
    ...game, fen, pgn, last_move_at: now,
    ...(result ? { status: 'finished', result, reason, finished_at: now } : {})
  };
  drawGame();
}

// ---------- puzzles ----------
let puzzle = null;  // the puzzle on screen

// Puzzle of the day: a different puzzle each day, in order.
function puzzleDay() {
  const start = Date.UTC(new Date().getUTCFullYear(), 0, 0);
  return Math.floor((Date.now() - start) / 864e5);
}

async function renderPuzzle(no = puzzleDay()) {
  leaveGame();
  const idx = ((no % PUZZLES.length) + PUZZLES.length) % PUZZLES.length;
  const { data } = await sb.from('puzzle_attempts').select('solved');
  const rows = data ?? [];
  puzzle = {
    no: idx,
    chess: new Chess(PUZZLES[idx].fen),
    step: 0,
    selected: null,
    last: null,
    message: PUZZLES[idx].prompt,
    attempted: false,
    failed: false,
    done: false,
    recorded: false,
    stats: { solved: rows.filter(r => r.solved).length, tried: rows.length }
  };
  drawPuzzle();
}

function drawPuzzle() {
  const pz = puzzle;
  if (!pz) return;
  const p = PUZZLES[pz.no];
  const targets = pz.selected && !pz.done
    ? pz.chess.moves({ square: pz.selected, verbose: true }).map(m => m.to)
    : [];
  const cells = boardCells(pz.chess, { last: pz.last, selected: pz.selected, targets });

  app.innerHTML = `
    <div class="card">
      <h2>${esc(p.title)}</h2>
      <p class="status">${esc(pz.message)}</p>
      <div class="board">${cells}</div>
      <div class="row replay">
        <button class="secondary" id="pz-show">Show answer</button>
        <button id="pz-next">Next puzzle</button>
        <span class="meta">Solved ${pz.stats.solved} of ${pz.stats.tried} tries</span>
      </div>
      <p class="meta"><a href="#">Back to lobby</a></p>
    </div>`;

  document.querySelectorAll('.sq').forEach(el => {
    el.onclick = () => onPuzzleSquare(el.dataset.sq);
  });
  document.getElementById('pz-show').onclick = showPuzzleAnswer;
  document.getElementById('pz-next').onclick = async () => {
    await recordPuzzle(false);
    renderPuzzle(pz.no + 1);
  };
}

function onPuzzleSquare(sq) {
  const pz = puzzle;
  if (!pz || pz.done || pz.busy) return;
  const turn = pz.chess.turn();
  if (pz.selected && pz.selected !== sq) {
    const legal = pz.chess.moves({ square: pz.selected, verbose: true }).some(m => m.to === sq);
    if (legal) return tryPuzzleMove(pz.selected, sq);
  }
  const piece = pz.chess.get(sq);
  pz.selected = piece && piece.color === turn && pz.selected !== sq ? sq : null;
  drawPuzzle();
}

function tryPuzzleMove(from, to) {
  const pz = puzzle;
  const solution = PUZZLES[pz.no].solution;
  pz.attempted = true;
  pz.selected = null;

  if (from + to !== solution[pz.step]) {
    pz.failed = true;
    pz.message = 'Not quite. Try another move.';
    return drawPuzzle();
  }

  pz.last = pz.chess.move({ from, to, promotion: 'q' });
  pz.step++;
  if (pz.step >= solution.length) return solvePuzzle();

  // The opponent's reply is played automatically after a short pause.
  pz.message = 'Correct. Watch the reply...';
  pz.busy = true;
  drawPuzzle();
  setTimeout(() => {
    if (puzzle !== pz) return;  // the player has moved on
    const reply = solution[pz.step];
    pz.last = pz.chess.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: 'q' });
    pz.step++;
    pz.busy = false;
    if (pz.step >= solution.length) return solvePuzzle();
    pz.message = 'Your move.';
    drawPuzzle();
  }, 600);
}

function solvePuzzle() {
  const pz = puzzle;
  pz.done = true;
  pz.message = pz.failed ? 'Solved, but not on the first try.' : 'Solved on the first try!';
  recordPuzzle(!pz.failed).then(drawPuzzle);
}

function showPuzzleAnswer() {
  const pz = puzzle;
  if (!pz || pz.done) return;
  const steps = PUZZLES[pz.no].solution
    .filter((_, i) => i % 2 === 0)
    .map(u => `${u.slice(0, 2)} to ${u.slice(2, 4)}`)
    .join(', then ');
  pz.done = true;
  pz.message = `The answer: ${steps}.`;
  recordPuzzle(false).then(drawPuzzle);
}

// Saves one try at a puzzle. Only tries where a move was made are saved, once each.
async function recordPuzzle(solved) {
  const pz = puzzle;
  if (!pz || pz.recorded || !pz.attempted) return;
  pz.recorded = true;
  pz.stats = { solved: pz.stats.solved + (solved ? 1 : 0), tried: pz.stats.tried + 1 };
  const { error } = await sb.from('puzzle_attempts').insert({ puzzle_no: pz.no, solved });
  if (error) alert(error.message);
}

async function resignGame() {
  if (!game || !confirm('Resign this game? Your opponent wins.')) return;
  const { error } = await sb.rpc('resign_game', { p_game: game.id });
  if (error) return alert(error.message);
  refresh();
}
