function overlapArea(a, b) {
  return (
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  );
}

// Search outwards from the marker. At spawn, a leader line lets labels fan out
// around a group of overlapping pawns while keeping every name on screen.
export function placeLabel(x, y, width, height, occupied, w, h) {
  let best = null,
    bestScore = Infinity;
  for (let ring = 0; ring < 6; ring++) {
    const dx = 10 + ring * 20,
      dy = 10 + ring * 14;
    for (const [ox, oy] of [
      [dx, -height / 2],
      [-width - dx, -height / 2],
      [-width / 2, dy],
      [-width / 2, -height - dy],
      [dx, dy],
      [-width - dx, dy],
      [dx, -height - dy],
      [-width - dx, -height - dy],
    ]) {
      const box = {
        x: Math.max(1, Math.min(w - width - 1, x + ox)),
        y: Math.max(1, Math.min(h - height - 1, y + oy)),
        w: width,
        h: height,
      };
      let score = 0;
      for (const other of occupied) score += overlapArea(box, other);
      if (!score) return box;
      if (score < bestScore) {
        best = box;
        bestScore = score;
      }
    }
  }
  return best;
}
