// Puzzles: the position, then the answer as moves in UCI form (from square, to square).
// The solution alternates: your move, then the opponent's reply (played automatically),
// then your move, and so on. Each one has been checked with chess.js.
export const PUZZLES = [
  {
    title: 'Back rank mate',
    prompt: 'White to move. Find the checkmate in one.',
    fen: '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1',
    solution: ['a1a8']
  },
  {
    title: 'Scholar\'s mate',
    prompt: 'White to move. The queen can deliver checkmate in one.',
    fen: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4',
    solution: ['h5f7']
  },
  {
    title: 'Queen and king mate',
    prompt: 'White to move. Checkmate in one. The king guards the queen.',
    fen: '7k/5Q2/6K1/8/8/8/8/8 w - - 0 1',
    solution: ['f7g7']
  },
  {
    title: 'Win the queen',
    prompt: 'White to move. A knight takes the free queen.',
    fen: '4k3/8/8/3q4/8/2N5/8/4K3 w - - 0 1',
    solution: ['c3d5']
  },
  {
    title: 'Win the rook',
    prompt: 'White to move. The bishop can take an undefended rook.',
    fen: '4k3/4r3/8/8/1B6/8/8/4K3 w - - 0 1',
    solution: ['b4e7']
  },
  {
    title: 'Rook on the back rank',
    prompt: 'White to move. Checkmate in one.',
    fen: 'k7/8/1K6/8/8/8/8/7R w - - 0 1',
    solution: ['h1h8']
  }
];
