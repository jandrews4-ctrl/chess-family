import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { Chess } from 'https://esm.sh/chess.js@1';

const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.CHESS_CONFIG;
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const app = document.getElementById('app');
const who = document.getElementById('who');

const FILES = 'abcdefgh';
const GLYPH = { k: '\u265A', q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E', p: '\u265F' };
const GAME_COLS =
  '*, white:profiles!games_white_id_fkey(display_name), black:profiles!games_black_id_fkey(display_name)';
const MOVE_DAYS = 7;

let me = null;        // your row in profiles
let game = null;      // the game on screen
let channel = null;   // realtime subscription for that game
let selected = null;  // square you picked up, e.g. 'e2'
let flipped = false;  // show the board from black's side

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtDate = iso => new Date(iso).toLocaleString(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
});

const deadline = iso => new Date(new Date(iso).getTime() + MOVE_DAYS * 864e5).toISOString();

const myColor = g => (g.white_id === me.id ? 'w' : g.black_id === me.id ? 'b' : null);

const opponentName = g => (myColor(g) === 'w'
  ? (g.black?.display_name ?? 'waiting for opponent')
  : (g.white?.display_name ?? 'opponent'));

function resultText(g) {
  if (g.result === 'draw') return `Draw (${g.reason})`;
  const winner = g.result === 'white' ? g.white?.display_name : g.black?.display_name;
  const why = g.reason === 'inactivity' ? 'no move for 7 days' : g.reason;
  return `${winner} won (${why})`;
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

  const { data, error } = await sb.from('profiles').select('*').eq('id', session.user.id).single();
  if (error) {
    app.innerHTML = `<div class="card">Could not load your profile: ${esc(error.message)}</div>`;
    return;
  }
  me = data;
  who.innerHTML = `${esc(me.display_name)} &middot; <a href="#" id="signout">Sign out</a>`;
  document.getElementById('signout').onclick = e => { e.preventDefault(); sb.auth.signOut(); };
  route();
});

function renderSignIn() {
  const j = location.hash.match(/^#join\/([A-Za-z0-9]{6})$/i);
  if (j) localStorage.setItem('pendingJoin', j[1]); // remember an invite across sign-in

  app.innerHTML = `
    <section class="card">
      <h2>Welcome</h2>
      <p>Sign in with your Google account to play. Wins, losses and draws are kept for the whole family.</p>
      <button id="google">Sign in with Google</button>
    </section>`;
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

  const open = location.hash.match(/^#game\/([0-9a-f-]{36})$/i);
  if (open) return openGame(open[1]);
  return renderLobby();
}

window.addEventListener('hashchange', route);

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

  const turnLabel = g => {
    if (g.status === 'waiting') return `Waiting for opponent (code ${esc(g.code)})`;
    const dueText = fmtDate(deadline(g.last_move_at));
    return g.fen.split(' ')[1] === myColor(g)
      ? `<b>Your move.</b> Due ${esc(dueText)}`
      : `Waiting on ${esc(opponentName(g))}. Due ${esc(dueText)}`;
  };

  app.innerHTML = `
    <section class="card">
      <h2>Scoreboard</h2>
      <table>
        <tr><th>Player</th><th>W</th><th>L</th><th>D</th></tr>
        ${board.map(p => `<tr><td>${esc(p.display_name)}</td><td>${p.wins}</td><td>${p.losses}</td><td>${p.draws}</td></tr>`).join('')}
      </table>
    </section>

    <section class="card">
      <h2>Play</h2>
      <div class="row"><button id="new">New game</button></div>
      <div class="row" style="margin-top:10px">
        <input id="code" placeholder="Invite code" maxlength="6" autocomplete="off">
        <button id="join" class="secondary">Join</button>
      </div>
    </section>

    <section class="card">
      <h2>Active games</h2>
      ${active.length
        ? active.map(g => `<p><a href="#game/${g.id}">vs ${esc(opponentName(g))}</a><br>${turnLabel(g)}</p>`).join('')
        : '<p>No active games.</p>'}
    </section>

    <section class="card">
      <h2>Game log</h2>
      ${finished.length
        ? finished.map(g => `<p>${esc(fmtDate(g.finished_at))}: ${esc(g.white?.display_name)} vs ${esc(g.black?.display_name)}<br>${esc(resultText(g))}</p>`).join('')
        : '<p>No finished games yet.</p>'}
    </section>`;

  document.getElementById('new').onclick = newGame;
  document.getElementById('join').onclick = () => joinGame(document.getElementById('code').value.trim());
}

async function newGame() {
  const { data, error } = await sb.rpc('create_game');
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

  channel = sb.channel(`game-${id}`)
    .on('postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'games', filter: `id=eq.${id}` },
      () => refresh())
    .subscribe();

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

function leaveGame() {
  if (channel) sb.removeChannel(channel);
  channel = null;
  game = null;
  selected = null;
}

function drawGame() {
  if (!game) return;
  const g = game;
  const chess = new Chess(g.fen);
  const mine = myColor(g);
  const board = chess.board();
  const canMove = g.status === 'active' && mine && chess.turn() === mine;
  const targets = canMove && selected
    ? chess.moves({ square: selected, verbose: true }).map(m => m.to)
    : [];

  let cells = '';
  for (let vr = 0; vr < 8; vr++) {
    for (let vc = 0; vc < 8; vc++) {
      const r = flipped ? 7 - vr : vr;   // board row 0 is rank 8
      const c = flipped ? 7 - vc : vc;
      const sq = FILES[c] + (8 - r);
      const p = board[r][c];
      const dark = (c + r) % 2 === 1;
      const cls = ['sq', dark ? 'dark' : 'light',
        sq === selected ? 'sel' : '',
        targets.includes(sq) ? 'target' : ''].join(' ');
      const glyph = p ? `<span class="piece ${p.color === 'w' ? 'pw' : 'pb'}">${GLYPH[p.type]}</span>` : '';
      cells += `<div class="${cls}" data-sq="${sq}">${glyph}</div>`;
    }
  }

  const names = { w: g.white?.display_name ?? 'White', b: g.black?.display_name ?? 'Black' };
  const top = flipped ? names.w : names.b;
  const bottom = flipped ? names.b : names.w;

  let status;
  if (g.status === 'waiting') {
    status = `Waiting for an opponent. Share the invite link or code <b>${esc(g.code)}</b>.`;
  } else if (g.status === 'finished') {
    status = `Game over: ${esc(resultText(g))}.`;
  } else {
    const who = chess.turn() === 'w' ? names.w : names.b;
    status = `${esc(who)} to move${canMove ? ' (your turn)' : ''}${chess.inCheck() ? ', check!' : ''}. `
      + `Must move by ${esc(fmtDate(deadline(g.last_move_at)))} or forfeit.`;
  }

  const inviteUrl = `${location.origin}${location.pathname}#join/${g.code}`;

  app.innerHTML = `
    <div class="card">
      <p class="status">${status}</p>
      <div class="players"><span>${esc(top)}</span></div>
      <div class="board">${cells}</div>
      <div class="players"><span>${esc(bottom)}</span></div>
      <div class="row">
        ${g.status === 'active' ? '<button id="resign" class="secondary">Resign</button>' : ''}
        ${g.status === 'waiting' ? '<button id="copy" class="secondary">Copy invite link</button>' : ''}
        <a href="#">Back to lobby</a>
      </div>
    </div>
    <div class="card">
      <h3>Moves</h3>
      <p class="pgn">${esc(g.pgn) || 'No moves yet.'}</p>
    </div>`;

  document.querySelectorAll('.sq').forEach(el => {
    el.onclick = () => onSquare(el.dataset.sq);
  });
  const resign = document.getElementById('resign');
  if (resign) resign.onclick = resignGame;
  const copy = document.getElementById('copy');
  if (copy) copy.onclick = () => navigator.clipboard.writeText(inviteUrl)
    .then(() => alert('Invite link copied. Send it to your family member.'));
}

async function onSquare(sq) {
  const g = game;
  if (!g || g.status !== 'active') return;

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

  // Work out whether this move ended the game.
  let result = null;
  let reason = null;
  if (chess.isGameOver()) {
    if (chess.isCheckmate()) {
      result = chess.turn() === 'w' ? 'black' : 'white';  // side to move is mated
      reason = 'checkmate';
    } else {
      result = 'draw';
      reason = chess.isStalemate() ? 'stalemate'
        : chess.isThreefoldRepetition() ? 'threefold repetition'
        : chess.isInsufficientMaterial() ? 'insufficient material'
        : '50-move rule';
    }
  }

  const fen = chess.fen();
  const pgn = chess.pgn();
  selected = null;

  const { error } = await sb.rpc('submit_move', {
    p_game: g.id, p_fen: fen, p_pgn: pgn, p_result: result, p_reason: reason
  });
  if (error) {
    alert(error.message);
    return refresh();
  }

  game = {
    ...game, fen, pgn, last_move_at: new Date().toISOString(),
    ...(result ? { status: 'finished', result, reason, finished_at: new Date().toISOString() } : {})
  };
  drawGame();
}

async function resignGame() {
  if (!game || !confirm('Resign this game? Your opponent wins.')) return;
  const { error } = await sb.rpc('resign_game', { p_game: game.id });
  if (error) return alert(error.message);
  refresh();
}
