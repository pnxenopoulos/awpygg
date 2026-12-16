import { drawUtility } from './effects.js';
import { fieldOfView, normalFov } from './fov.js';
import { placeLabel } from './map-labels.js';
import { drawItemIcon, itemName, itemUrl } from './equipment.js';
const colors = { 2: '#ffc06a', 3: '#93c8ff' };
const missing = -2147483648;

export function radarImage(map, lower) {
  return './assets/game/radars/' + map + (lower ? '_lower' : '') + '.png';
}

// Fractions of the original overview, before fitting, panning or zooming.
export function radarPoint(transform, x, y) {
  const span = transform.scale * 1024;
  return [(x - transform.pos_x) / span, (transform.pos_y - y) / span];
}

export function lowerFloor(transform, z) {
  const lower = transform.verticalsections?.lower;
  return !!lower && z >= +lower.AltitudeMin && z < +lower.AltitudeMax;
}

// Fit the visible overview, excluding the transparent border shipped with many radars.
export function imageBounds(img) {
  const thumb = document.createElement('canvas');
  const n = 128;
  thumb.width = n;
  thumb.height = n;
  const ctx = thumb.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, n, n);
  const pixels = ctx.getImageData(0, 0, n, n).data;
  let left = n,
    top = n,
    right = -1,
    bottom = -1;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (pixels[(y * n + x) * 4 + 3] < 150) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return right < left
    ? null
    : {
        x: left / n,
        y: top / n,
        w: (right - left + 1) / n,
        h: (bottom - top + 1) / n,
      };
}

// A short angular guide, independent of the viewport aspect ratio. Draw
// behind every marker and label so overlapping fans don't obscure players.
export function drawCone(ctx, p, fov, radius, selected) {
  const color = colors[p.side];
  const angle = -p.yaw * Math.PI / 180;
  const half = fov * Math.PI / 360;
  const scoped = fov < normalFov;
  const { x, y } = p;
  const fill = ctx.createRadialGradient(x, y, 0, x, y, radius);
  fill.addColorStop(0, color + (scoped || selected ? 'c0' : '85'));
  fill.addColorStop(.65, color + (scoped || selected ? '64' : '38'));
  fill.addColorStop(1, color + (scoped || selected ? '35' : '13'));
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.arc(x, y, radius, angle - half, angle + half);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = selected || scoped ? 1.45 : 1;
  ctx.strokeStyle = selected ? '#fff' : color + (scoped ? 'ec' : '90');
  ctx.stroke();
}

export class Radar {
  showFov = false;

  constructor(canvas, onSelect) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSelect = onSelect;
    this.bombMarker = document.getElementById('planted-bomb');
    this.players = [];
    this.hit = [];
    this.icons = new Map();
    this.reset();
    this.resize = new ResizeObserver(() => this.draw());
    this.resize.observe(canvas);
    this.stage = canvas.parentElement;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.drag = {
        x: e.clientX,
        y: e.clientY,
        dx: this.dx,
        dy: this.dy,
        moved: false,
      };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.drag || this.zoom <= 1) return;
      const x = e.clientX - this.drag.x,
        y = e.clientY - this.drag.y;
      if (Math.abs(x) + Math.abs(y) > 3) this.drag.moved = true;
      this.stage.classList.toggle('dragging', this.drag.moved);
      this.dx = this.drag.dx + x;
      this.dy = this.drag.dy + y;
      this.draw();
    });
    canvas.addEventListener('pointerup', (e) => {
      if (this.drag && !this.drag.moved) {
        const rect = canvas.getBoundingClientRect();
        const p = this.hit.findLast(
          (p) =>
            Math.hypot(
              p.x - e.clientX + rect.left,
              p.y - e.clientY + rect.top,
            ) < 14,
        );
        this.onSelect(p?.id ?? null);
      }
      this.drag = null;
      this.stage.classList.remove('dragging');
    });
    canvas.addEventListener('pointercancel', () => {
      this.drag = null;
      this.stage.classList.remove('dragging');
    });
  }

  reset() {
    this.zoom = 1;
    this.dx = 0;
    this.dy = 0;
  }
  setZoom(value, pointer) {
    const next = Math.max(1, Math.min(3, value));
    if (next === 1) {
      this.reset();
    } else if (pointer) {
      // Keep the same world position under the cursor as the radar scales.
      const rect = this.canvas.getBoundingClientRect();
      const ratio = next / this.zoom;
      this.dx +=
        (1 - ratio) * (pointer.clientX - rect.left - rect.width / 2 - this.dx);
      this.dy +=
        (1 - ratio) * (pointer.clientY - rect.top - rect.height / 2 - this.dy);
    }
    this.zoom = next;
    this.stage.classList.toggle('pannable', this.zoom > 1);
    this.draw();
  }
  configure(map, transform, lower = false) {
    this.map = map;
    this.transform = transform;
    this.lower = lower;
    this.background = null;
    this.imageFailed = false;
    this.bounds = null;
    if (transform && !transform.positionOnly) {
      const img = new Image();
      this.background = img;
      img.onload = () => {
        if (this.background === img) {
          this.bounds = imageBounds(img);
          this.draw();
        }
      };
      img.onerror = () => {
        if (img === this.background) {
          this.imageFailed = true;
          this.draw();
        }
      };
      img.src = radarImage(map, lower);
    }
    this.draw();
  }
  getIcon(item) {
    if (!item) return null;
    let icon = this.icons.get(item);
    if (!icon) {
      icon = new Image();
      this.icons.set(item, icon);
      icon.onload = () => this.draw();
      icon.src = itemUrl(item);
    }
    return icon.complete && icon.naturalWidth ? icon : null;
  }

  update(players, selected, effects = this.effects) {
    this.effects = effects;
    this.players = players;
    this.selected = selected;
    this.draw();
  }
  draw() {
    const canvas = this.canvas,
      ctx = this.ctx;
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (
      canvas.width !== Math.round(w * dpr) ||
      canvas.height !== Math.round(h * dpr)
    ) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.hit = [];
    const transform = this.transform;
    const notice = document.querySelector('#map-notice');
    notice.hidden = !!transform && !transform.positionOnly && !this.imageFailed;
    if (!notice.hidden)
      notice.textContent = this.imageFailed
        ? 'Radar image unavailable.'
        : 'World coordinates · radar unavailable';
    if (!transform) {
      this.bombMarker.hidden = true;
      return;
    }
    // The overview contains padding around the playable area; preserve one scale on both axes.
    const bounds = this.bounds ?? { x: 0, y: 0, w: 1, h: 1 };
    const size = Math.min((w - 32) / bounds.w, (h - 40) / bounds.h) * this.zoom;
    const limitX = Math.max(0, (size - w) / 2) + w * 0.28,
      limitY = Math.max(0, (size - h) / 2) + h * 0.28;
    this.dx = Math.max(-limitX, Math.min(limitX, this.dx));
    this.dy = Math.max(-limitY, Math.min(limitY, this.dy));
    const left = w / 2 - (bounds.x + bounds.w / 2) * size + this.dx;
    const top = h / 2 - (bounds.y + bounds.h / 2) * size + this.dy;
    if (this.background?.complete && this.background.naturalWidth) {
      ctx.filter = 'brightness(1.48) saturate(.82)';
      ctx.drawImage(this.background, left, top, size, size);
      ctx.filter = 'none';
    }
    const project = (x, y) => {
      const [u, v] = radarPoint(transform, x, y);
      return [left + u * size, top + v * size];
    };
    const onFloor = (z) => lowerFloor(transform, z) === this.lower;
    const points = this.players
      .filter((p) => p.hp > 0 && p.x !== missing && p.y !== missing && onFloor(p.z))
      .map((p) => {
        const [x, y] = project(p.x, p.y);
        return { ...p, x, y, fov: fieldOfView(p, this.effects) };
      });
    if (this.showFov) {
      const radius = Math.max(62, size * .12);
      ctx.save();
      for (const p of points) drawCone(ctx, p, p.fov, radius, p.id === this.selected);
      ctx.restore();
    }
    drawUtility(
      ctx,
      this.effects,
      project,
      onFloor,
      size / 1024 / transform.scale,
      (item) => this.getIcon(item),
    );
    // Only label observed plant sites. Each label is centered on the recorded plants.
    ctx.save();
    ctx.font = '600 17px "Barlow Condensed",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const site of this.sites || []) {
      if (!onFloor(site.z)) continue;
      const [x, y] = project(site.x, site.y);
      ctx.fillStyle = '#322f27d9';
      ctx.fillRect(x - 9, y - 10, 18, 20);
      ctx.strokeStyle = '#b29d7399';
      ctx.strokeRect(x - 9, y - 10, 18, 20);
      ctx.fillStyle = '#e0c594';
      ctx.fillText(site.name, x, y);
    }
    ctx.restore();
    const visible = points.filter((p) => p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h);
    const occupied = visible.map((p) => ({
      x: p.x - 8,
      y: p.y - 8,
      w: 16,
      h: 16,
    }));
    const bomb = this.effects?.bomb;
    this.bombMarker.hidden = true;
    if (bomb && onFloor(bomb.position[2])) {
      const [x, y] = project(...bomb.position);
      if (x >= 0 && x <= w && y >= 0 && y <= h) {
        this.bombMarker.hidden = false;
        this.bombMarker.style.transform = 'translate(' + x + 'px,' + y + 'px)';
        this.bombMarker.setAttribute(
          'aria-label',
          bomb.site ? 'Planted C4 at ' + bomb.site : 'Planted C4',
        );
        occupied.push({ x: x - 23, y: y - 31, w: 46, h: 34 });
      }
    }
    for (const flight of this.effects?.flights ?? []) {
      const [, wx, wy, wz] = flight.head;
      if (!onFloor(wz)) continue;
      const [x, y] = project(wx, wy);
      occupied.push({ x: x - 9, y: y - 9, w: 18, h: 18 });
    }
    const labels = [];
    for (const p of visible) {
      const { x, y } = p,
        color = colors[p.side],
        selected = p.id === this.selected;
      this.hit.push(p);
      const angle = (-p.yaw * Math.PI) / 180;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      const firing = this.effects?.firing.has(p.id);
      if (firing) {
        ctx.beginPath();
        ctx.moveTo(8, 0);
        ctx.lineTo(16, -5);
        ctx.lineTo(16, -2);
        ctx.lineTo(32, 0);
        ctx.lineTo(16, 2);
        ctx.lineTo(16, 5);
        ctx.closePath();
        ctx.fillStyle = '#ffab34';
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(9, 0);
        ctx.lineTo(16, -1.7);
        ctx.lineTo(25, 0);
        ctx.lineTo(16, 1.7);
        ctx.closePath();
        ctx.fillStyle = '#fff8cb';
        ctx.fill();
      }
      ctx.beginPath();
      ctx.moveTo(4, -4);
      ctx.lineTo(15, 0);
      ctx.lineTo(4, 4);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();
      ctx.beginPath();
      ctx.arc(x, y, selected ? 7 : 5.7, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#111820';
      ctx.stroke();
      if (selected || p.flags & 1) {
        ctx.beginPath();
        ctx.arc(x, y, selected ? 10 : 8.5, 0, Math.PI * 2);
        ctx.strokeStyle = selected ? '#fff' : '#efbc64';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      const text = p.name,
        item = itemName(p.weapon) + (this.showFov && p.fov < normalFov ? ' · ' + p.fov + '°' : '');
      const icon = this.getIcon(p.weapon);
      ctx.font = '600 12px Barlow,sans-serif';
      const nameWidth = ctx.measureText(text).width;
      ctx.font = '11px Barlow,sans-serif';
      const width = Math.min(
        w - 2,
        Math.ceil(
          Math.max(nameWidth, ctx.measureText(item).width + (icon ? 22 : 0)) +
            10,
        ),
      );
      const box = placeLabel(x, y, width, 28, occupied, w, h);
      occupied.push(box);
      labels.push({ box, text, item, icon, color, selected, firing, x, y });
    }
    for (const {
      box,
      text,
      item,
      icon,
      color,
      selected,
      firing,
      x,
      y,
    } of labels) {
      ctx.strokeStyle = color + '75';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(
        Math.max(box.x, Math.min(box.x + box.w, x)),
        Math.max(box.y, Math.min(box.y + box.h, y)),
      );
      ctx.stroke();
      ctx.fillStyle = '#10151bee';
      ctx.fillRect(box.x, box.y, box.w, box.h);
      ctx.fillStyle = firing ? '#ffbc55' : color;
      ctx.fillRect(box.x, box.y, 2, box.h);
      ctx.font = '600 12px Barlow,sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = selected ? '#fff' : color;
      ctx.fillText(text, box.x + 5, box.y + 8, box.w - 8);
      if (icon) drawItemIcon(ctx, icon, box.x + 5, box.y + 16, 18, 9);
      ctx.font = '11px Barlow,sans-serif';
      ctx.fillStyle = '#d5dce3';
      const inset = icon ? 27 : 5;
      ctx.fillText(
        item,
        box.x + inset,
        box.y + 21,
        Math.max(1, box.w - inset - 2),
      );
    }
  }
}
