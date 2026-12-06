// gesture: pointer capture → a stream of rich touch features.
// Uses Pointer Events (unified touch / pen / mouse) with coalesced events for
// sub-frame resolution. Android reports contact size (width/height) on most
// phones but rarely real pressure, so `size` is the main expressive channel.

/** Contact size in CSS px, or null when the device doesn't report it. */
export function contactSize(e) {
  const s = Math.max(e.width || 0, e.height || 0);
  return e.pointerType === 'touch' && s > 1.5 ? s : null;
}

export class Gestures {
  /**
   * @param {HTMLElement} el
   * @param {{onDown?:Function,onMove?:Function,onUp?:Function}} handlers
   */
  constructor(el, handlers = {}) {
    this.el = el;
    this.h = handlers;
    /** @type {Map<number, any>} */
    this.pointers = new Map();
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', this._down, { passive: false });
    // pointerrawupdate arrives as soon as the OS reports movement, instead of
    // waiting for the next animation frame like pointermove (saves up to a frame).
    this.raw = 'onpointerrawupdate' in window;
    if (this.raw) {
      el.addEventListener('pointerrawupdate', this._move);
      el.addEventListener('pointermove', (e) => { if (this.pointers.has(e.pointerId)) e.preventDefault(); }, { passive: false });
    } else {
      el.addEventListener('pointermove', this._move, { passive: false });
    }
    el.addEventListener('pointerup', this._up);
    el.addEventListener('pointercancel', this._up);
    el.addEventListener('lostpointercapture', this._up);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _pos(e) {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  _down = (e) => {
    e.preventDefault();
    try { this.el.setPointerCapture(e.pointerId); } catch {}
    const { x, y } = this._pos(e);
    const p = {
      id: e.pointerId, type: e.pointerType, x, y, x0: x, y0: y, vx: 0, vy: 0,
      t: e.timeStamp, t0: e.timeStamp, size: contactSize(e), pressure: e.pressure, data: {},
    };
    this.pointers.set(e.pointerId, p);
    this.h.onDown?.(p, e);
  };

  _move = (e) => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    if (e.cancelable) e.preventDefault();
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    const list = evs.length ? evs : [e];
    for (const ce of list) {
      const { x, y } = this._pos(ce);
      const dt = Math.max(1, ce.timeStamp - p.t) / 1000;
      // Smoothed velocity in px/s.
      p.vx += ((x - p.x) / dt - p.vx) * 0.35;
      p.vy += ((y - p.y) / dt - p.vy) * 0.35;
      p.x = x; p.y = y; p.t = ce.timeStamp;
      const s = contactSize(ce);
      if (s) p.size = s;
      p.pressure = ce.pressure;
    }
    this.h.onMove?.(p, e, list.length);
  };

  _up = (e) => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    this.h.onUp?.(p, e);
  };

  /** Distance and angle between the first two pointers (or null). */
  pair() {
    if (this.pointers.size < 2) return null;
    const [a, b] = [...this.pointers.values()];
    return { dist: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x), a, b };
  }
}
