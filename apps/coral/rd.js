// Gray-Scott reaction-diffusion (two chemicals, U feeds V; V eats U and slowly dies).
// From a few seeds it grows coral, spots, stripes or travelling waves depending on feed (F) and kill (k).
// Plain module: used by the page and by the Node tests.
export const PATTERNS = {
  coral:     { name: 'Coral',     F: 0.0545, k: 0.062,  desc: 'Branching growth that fills the field' },
  mitosis:   { name: 'Mitosis',   F: 0.0367, k: 0.0649, desc: 'Cells that split and divide' },
  maze:      { name: 'Maze',      F: 0.029,  k: 0.057,  desc: 'Winding lines that wander and settle' },
  waves:     { name: 'Waves',     F: 0.018,  k: 0.051,  desc: 'Pulses that travel and collide' },
  flicker:   { name: 'Flicker',   F: 0.025,  k: 0.06,   desc: 'Restless, never quite settling' },
};

export class Field {
  constructor(w, h) {
    this.w = w; this.h = h;
    this.u = new Float32Array(w * h).fill(1); this.v = new Float32Array(w * h);
    this.u2 = new Float32Array(w * h); this.v2 = new Float32Array(w * h);
    this.F = 0.0545; this.k = 0.062;
  }
  seed(x, y, r, amt = 1) {
    const { w, h, u, v } = this;
    for (let j = Math.max(0, Math.floor(y - r)); j <= Math.min(h - 1, Math.ceil(y + r)); j++)
      for (let i = Math.max(0, Math.floor(x - r)); i <= Math.min(w - 1, Math.ceil(x + r)); i++) {
        const d = Math.hypot(i - x, j - y) / r; if (d > 1) continue;
        const a = amt * (1 - d * d);
        const p = j * w + i; v[p] = Math.min(1, v[p] + 0.5 * a); u[p] = Math.max(0, u[p] - 0.5 * a);
      }
  }
  clear() { this.u.fill(1); this.v.fill(0); }
  // One time step (Karl Sims' formulation: Du 1, Dv 0.5, 3×3 Laplacian), edges wrap around.
  step(n = 1) {
    const { w, h, F, k } = this;
    for (let s = 0; s < n; s++) {
      const u = this.u, v = this.v, U = this.u2, V = this.v2;
      for (let y = 0; y < h; y++) {
        const ym = (y === 0 ? h - 1 : y - 1) * w, y0 = y * w, yp = (y === h - 1 ? 0 : y + 1) * w;
        for (let x = 0; x < w; x++) {
          const xm = x === 0 ? w - 1 : x - 1, xp = x === w - 1 ? 0 : x + 1, p = y0 + x;
          const lu = 0.2 * (u[y0 + xm] + u[y0 + xp] + u[ym + x] + u[yp + x]) + 0.05 * (u[ym + xm] + u[ym + xp] + u[yp + xm] + u[yp + xp]) - u[p];
          const lv = 0.2 * (v[y0 + xm] + v[y0 + xp] + v[ym + x] + v[yp + x]) + 0.05 * (v[ym + xm] + v[ym + xp] + v[yp + xm] + v[yp + xp]) - v[p];
          const uvv = u[p] * v[p] * v[p];
          U[p] = u[p] + (lu - uvv + F * (1 - u[p]));
          V[p] = v[p] + (0.5 * lv + uvv - (F + k) * v[p]);
        }
      }
      this.u = U; this.v = V; this.u2 = u; this.v2 = v;
    }
  }
  mean() { let s = 0; for (let i = 0; i < this.v.length; i++) s += this.v[i]; return s / this.v.length; }
}
