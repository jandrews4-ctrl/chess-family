// A simple computer opponent. Each level searches a little deeper and makes
// fewer random mistakes. Level 0 means "not a bot game".
import { Chess } from 'https://esm.sh/chess.js@1';

export const BOT_LEVELS = {
  1: { name: 'Bot: Beginner', depth: 1, mistakeChance: 0.5 },
  2: { name: 'Bot: Intermediate', depth: 2, mistakeChance: 0.2 },
  3: { name: 'Bot: Advanced', depth: 3, mistakeChance: 0 }
};

const VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

// Material from the point of view of the side to move.
function evaluate(chess) {
  let score = 0;
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq) continue;
      score += sq.color === 'w' ? VALUE[sq.type] : -VALUE[sq.type];
    }
  }
  return chess.turn() === 'w' ? score : -score;
}

// Negamax with alpha-beta pruning: best score for the side to move.
function search(chess, depth, alpha, beta) {
  if (depth === 0) return evaluate(chess);
  const moves = chess.moves({ verbose: true });
  if (moves.length === 0) {
    return chess.inCheck() ? -100000 : 0;  // checkmate or stalemate
  }
  let best = -Infinity;
  for (const m of moves) {
    chess.move(m);
    const score = -search(chess, depth - 1, -beta, -alpha);
    chess.undo();
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

// Returns the bot's move as { from, to, promotion } or null if there is no move.
export function pickBotMove(fen, level) {
  const cfg = BOT_LEVELS[level] ?? BOT_LEVELS[1];
  const chess = new Chess(fen);
  const moves = chess.moves({ verbose: true });
  if (moves.length === 0) return null;

  // Beginners sometimes just play a random legal move.
  if (Math.random() < cfg.mistakeChance) {
    const m = moves[Math.floor(Math.random() * moves.length)];
    return { from: m.from, to: m.to, promotion: m.promotion };
  }

  let best = null;
  let bestScore = -Infinity;
  for (const m of moves) {
    chess.move(m);
    // Small random nudge so equal moves are not always played in the same order.
    const score = -search(chess, cfg.depth - 1, -Infinity, Infinity) + Math.random();
    chess.undo();
    if (score > bestScore) {
      bestScore = score;
      best = { from: m.from, to: m.to, promotion: m.promotion };
    }
  }
  return best;
}
