import { basis, clamp, offset, overview, radians } from './scene.js';

export class CameraControls {
  keys = new Set();
  pointers = new Map();

  constructor(canvas, redraw) {
    this.canvas = canvas;
    this.redraw = redraw;
    canvas.oncontextmenu = (e) => e.preventDefault();
    canvas.onpointerdown = (e) => {
      if (this.mode === 'pov') return;
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, e);
    };
    canvas.onlostpointercapture = (e) => this.pointers.delete(e.pointerId);
    canvas.onpointermove = (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev || !this.camera) return;
      this.pointers.set(e.pointerId, e);
      const dx = e.clientX - prev.clientX, dy = e.clientY - prev.clientY;
      if (this.pointers.size === 2) {
        const other = [...this.pointers.values()].find((p) => p.pointerId !== e.pointerId);
        const distance = (p) => Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY);
        this.zoom(Math.max(1, distance(prev)) / Math.max(1, distance(e)));
        this.pan(dx / 2, dy / 2);
      } else if (e.shiftKey || (e.buttons & 6)) {
        this.pan(dx, dy);
      } else {
        this.turn(dx * .006, dy * .006);
      }
      redraw();
    };
    canvas.addEventListener('wheel', (e) => {
      if (!this.camera || this.mode === 'pov' || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      const pixels = e.deltaY * [1, 16, canvas.clientHeight][e.deltaMode];
      const rect = canvas.getBoundingClientRect();
      this.zoom(Math.exp(clamp(pixels / 550, -.7, .7)),
        e.clientX - rect.left - rect.width / 2, e.clientY - rect.top - rect.height / 2);
      redraw();
    }, { passive: false });
    canvas.onkeydown = (e) => {
      if (!this.camera || this.mode === 'pov' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight',
        'Equal', 'Minus', 'ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft'].includes(e.code)) return;
      e.preventDefault();
      e.stopPropagation();
      this.keys.add(e.code);
      redraw();
    };
    canvas.onkeyup = (e) => this.keys.delete(e.code);
    canvas.onblur = () => this.keys.clear();
  }

  reset(bounds) {
    this.bounds = bounds;
    this.mode = 'orbit';
    this.camera = overview(bounds, this.canvas.clientWidth / this.canvas.clientHeight || 1);
    this.keys.clear();
    this.pointers.clear();
  }

  switchTo(mode) {
    const c = this.camera;
    if (mode === 'fly' && c.distance) {
      c.target = offset(c.target, basis(c.yaw, c.pitch).forward, -c.distance);
      c.distance = 0;
    } else if (mode === 'orbit' && !c.distance) {
      c.distance = this.bounds.span * .16;
      c.target = offset(c.target, basis(c.yaw, c.pitch).forward, c.distance);
    }
    this.keys.clear();
    this.mode = mode;
  }

  turn(dx, dy) {
    const c = this.camera;
    c.yaw += this.mode === 'fly' ? -dx : dx;
    c.pitch = clamp(c.pitch + dy, -89 * radians, 89 * radians);
  }

  pan(dx, dy) {
    const c = this.camera;
    const { right, up } = basis(c.yaw, c.pitch);
    const scale = (c.distance || 500) / this.canvas.clientHeight;
    c.target = offset(offset(c.target, right, -dx * scale), up, dy * scale);
  }

  zoom(factor, x = 0, y = 0) {
    const c = this.camera;
    if (!c.distance) {
      c.target = offset(c.target, basis(c.yaw, c.pitch).forward, (1 - factor) * 600);
      return;
    }
    const next = clamp(c.distance * factor, 36, this.bounds.span * 6);
    // Keep the point under the cursor fixed on the plane through the orbit center.
    this.pan(x * (next / c.distance - 1), y * (next / c.distance - 1));
    c.distance = next;
  }

  advance(dt) {
    if (!this.keys.size) return false;
    const pressed = (code) => Number(this.keys.has(code));
    const c = this.camera;
    const { right, forward } = basis(c.yaw, this.mode === 'fly' ? c.pitch : 0);
    const speed = dt * (c.distance ? c.distance * .58 : 580) *
      (pressed('ShiftLeft') || pressed('ShiftRight') ? 3 : 1);
    c.target = offset(c.target, right, speed * (pressed('KeyD') - pressed('KeyA')));
    c.target = offset(c.target, forward, speed * (pressed('KeyW') - pressed('KeyS')));
    c.target[2] += speed * (pressed('KeyE') - pressed('KeyQ'));
    this.turn(dt * (pressed('ArrowRight') - pressed('ArrowLeft')),
      dt * (pressed('ArrowDown') - pressed('ArrowUp')));
    this.zoom(Math.exp(dt * (pressed('Minus') - pressed('Equal'))));
    return true;
  }
}
