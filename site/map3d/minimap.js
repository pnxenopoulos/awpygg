import { drawCone, imageBounds, lowerFloor, radarImage, radarPoint } from '../radar.js';
import { fieldOfView } from '../fov.js';
import { livePlayer } from './players.js';

// Keep the overview independent of the radar's pan, zoom and stats selection.
export class Minimap {
  markers = new Map();

  constructor(root, follow) {
    this.root = root;
    this.field = root.querySelector('.mini-field');
    this.label = root.querySelector('.mini-name');
    // Draw in overview coordinates. The image, cones and buttons resize
    // together when changing floors, resizing or entering fullscreen.
    this.cones = document.createElement('canvas');
    this.cones.width = this.cones.height = 512;
    this.cones.hidden = true;
    this.cones.setAttribute('aria-hidden', 'true');
    this.ctx = this.cones.getContext('2d');
    this.ctx.scale(2, 2);
    // Nearby dots have overlapping tap targets. Pick the closest center.
    root.onclick = (event) => {
      const marker = event.detail ? this.nearest(event) : event.target;
      if (marker?.dataset.id) follow(marker.dataset.id);
    };
    root.onpointermove = (event) => this.hover(this.nearest(event));
    root.onpointerleave = () => this.hover(null);
    root.onfocusin = (event) => this.hover(event.target);
    root.onfocusout = () => this.hover(null);
  }

  nearest(event) {
    const rect = this.field.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    let best = null, distance = event.pointerType === 'touch' ? 15 : 10;
    for (const marker of this.markers.values()) {
      const d = Math.hypot(marker.x * rect.width - x, marker.y * rect.height - y);
      if (d < distance) {
        distance = d;
        best = marker.button;
      }
    }
    return best;
  }

  hover(button) {
    if (button === this.hovered) return;
    this.hovered?.classList.remove('hovered');
    this.hovered = button;
    button?.classList.add('hovered');
    this.label.textContent = button?.dataset.name ?? '';
  }

  configure(map, transform) {
    this.transform = transform;
    this.root.hidden = !transform;
    this.hover(null);
    this.markers.clear();
    this.field.replaceChildren(this.cones);
    this.field.removeAttribute('style');
    this.images = [];
    this.lower = false;
    if (!transform || transform.positionOnly) return;
    for (const lower of transform.verticalsections?.lower ? [false, true] : [false]) {
      const image = new Image();
      image.alt = '';
      image.hidden = lower;
      image.draggable = false;
      image.onload = () => this.fit();
      image.onerror = () => image.remove();
      image.src = radarImage(map, lower);
      this.field.prepend(image);
      this.images.push(image);
    }
  }

  // Fit both floors together so changing floors keeps every marker in place.
  fit() {
    const boxes = this.images.filter((img) => img.complete && img.naturalWidth)
      .map(imageBounds).filter(Boolean);
    if (!boxes.length) return;
    const left = Math.min(...boxes.map((b) => b.x));
    const top = Math.min(...boxes.map((b) => b.y));
    const w = Math.max(...boxes.map((b) => b.x + b.w)) - left;
    const h = Math.max(...boxes.map((b) => b.y + b.h)) - top;
    const size = 92 / Math.max(w, h);
    this.field.style.width = size + '%';
    this.field.style.left = 50 - (left + w / 2) * size + '%';
    this.field.style.top = 50 - (top + h / 2) * size + '%';
  }

  update(players, followed, timeline) {
    if (!this.transform) return;
    const live = players.filter(livePlayer);
    const current = live.find((p) => p.id === followed);
    const lower = !!current && lowerFloor(this.transform, current.z);
    if (lower !== this.lower) {
      this.lower = lower;
      this.images.forEach((img, i) => { img.hidden = Boolean(i) !== lower; });
    }
    for (const [id, marker] of this.markers) {
      if (live.some((p) => p.id === id)) continue;
      if (this.hovered === marker.button) this.hover(null);
      marker.button.remove();
      this.markers.delete(id);
    }
    const showFov = !!timeline?.showFov;
    this.cones.hidden = !showFov;
    if (showFov) this.ctx.clearRect(0, 0, 256, 256);
    for (const p of live) {
      let marker = this.markers.get(p.id);
      if (!marker) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.id = p.id;
        this.field.append(button);
        marker = { button };
        this.markers.set(p.id, marker);
      }
      const { button } = marker;
      if (button.dataset.name !== p.name) {
        button.dataset.name = p.name;
        button.setAttribute('aria-label', 'Follow ' + p.name);
      }
      [marker.x, marker.y] = radarPoint(this.transform, p.x, p.y);
      button.style.left = marker.x * 100 + '%';
      button.style.top = marker.y * 100 + '%';
      button.style.rotate = -p.yaw + 'deg';
      button.classList.toggle('ct', p.side === 3);
      const otherFloor = lowerFloor(this.transform, p.z) !== this.lower;
      button.classList.toggle('other-floor', otherFloor);
      button.classList.toggle('carrier', !!(p.flags & 1));
      if (showFov) {
        const point = { x: marker.x * 256, y: marker.y * 256, yaw: p.yaw, side: p.side };
        this.ctx.globalAlpha = otherFloor ? .4 : 1;
        drawCone(this.ctx, point, fieldOfView(p, timeline.effects), 40, p.id === followed);
      }
      const pressed = String(p.id === followed);
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
    }
  }
}
