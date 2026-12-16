import { decodeMesh, mapBounds, pickSurface, playerView, project, projection, sceneUniforms } from './scene.js';
import { CameraControls } from './controls.js';
import { placeLabel } from '../map-labels.js';
import { Figures, livePlayer } from './players.js';
import { webgpu } from './webgpu.js';
import { webgl } from './webgl.js';

const template = `
  <div class="scene-viewport">
    <div class="scene-markers"></div>
    <div class="scene-tools">
      <select aria-label="3D camera">
        <option value="orbit">Orbit</option>
        <option value="fly">Free flight</option>
      </select>
      <span class="scene-north" aria-hidden="true">
        <svg viewBox="0 0 32 32"><path d="M16 2 8 26 16 21 24 26Z" fill="currentColor"/><path d="M16 2V21L24 26Z" fill="#ba7714"/></svg>
        N
      </span>
    </div>
    <div class="scene-actions">
      <label title="Hide geometry above this height in map units">
        Height <input type="range" aria-label="Cutaway height" /><output>Full</output>
      </label>
      <div>
        <button type="button" title="Zoom out" aria-label="Zoom out">−</button>
        <button type="button" title="Zoom in" aria-label="Zoom in">+</button>
        <button type="button" title="Reset view" aria-label="Reset 3D view">
          <svg viewBox="0 0 24 24"><path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/></svg>
        </button>
        <button type="button" title="Toggle fullscreen" aria-label="Toggle fullscreen">
          <svg viewBox="0 0 24 24"><path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/></svg>
        </button>
      </div>
    </div>
    <p class="scene-message" role="status" hidden></p>
  </div>
  <div class="scene-footer"><span></span><small></small></div>
`;

export class MapViewer {
  figures = new Figures();
  players = [];
  tags = new Map();

  constructor(root) {
    this.root = root;
    root.innerHTML = template;
    const get = (selector) => root.querySelector(selector);
    this.viewport = get('.scene-viewport');
    this.markers = get('.scene-markers');
    this.camera = get('select');
    this.cut = get('input');
    this.height = get('output');
    this.north = get('.scene-north svg');
    this.message = get('.scene-message');
    this.help = get('.scene-footer span');
    this.info = get('small');
    this.camera.onchange = () => this.changeCamera();
    this.cut.oninput = () => {
      this.height.textContent = this.cut.value === this.cut.max ? 'Full' : this.cut.value;
      this.redraw();
    };
    const [out, zoom, reset, fullscreen] = root.querySelectorAll('.scene-actions button');
    this.zoomButtons = [out, zoom];
    out.onclick = () => { this.controls.zoom(1.3); this.redraw(); };
    zoom.onclick = () => { this.controls.zoom(1 / 1.3); this.redraw(); };
    reset.onclick = () => this.reset();
    fullscreen.hidden = !document.fullscreenEnabled;
    fullscreen.onclick = async () => {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.requestFullscreen();
    };
    this.resize = new ResizeObserver(() => this.redraw());
    this.resize.observe(this.viewport);
    this.clear('Loading…');
  }

  status(text) {
    this.message.textContent = text;
    this.message.hidden = !text;
  }

  clear(text) {
    this.loadId = Symbol();
    this.root.classList.add('scene-loading');
    this.bounds = this.mesh = null;
    this.info.textContent = this.help.textContent = '';
    this.status(text);
    this.setFrame([]);
  }

  async recover(node) {
    if (this.canvas !== node) return;
    this.renderer = null;
    this.status('Switching to WebGL 2…');
    // A browser restarting its GPU process may briefly reject both contexts.
    this.pending = new Promise((resolve) => setTimeout(resolve, 400))
      .then(() => this.initialize(false));
    try {
      await this.pending;
      if (this.mesh) this.upload();
    } catch (error) {
      this.clear(error.message);
    } finally {
      this.pending = null;
    }
  }

  async initialize(preferGPU = true) {
    const canvas = () => {
      const node = document.createElement('canvas');
      node.tabIndex = 0;
      node.setAttribute('aria-label', '3D map. Arrow keys to rotate, W A S D to move, Q and E for elevation.');
      return node;
    };
    const lost = () => {
      this.renderer = null;
      this.clear('Graphics connection lost. Reload the viewer to try again.');
    };
    let node = canvas();
    if (preferGPU && navigator.gpu) {
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter) {
          const gpuCanvas = node;
          this.renderer = await webgpu(node, adapter, () => this.recover(gpuCanvas));
        }
      } catch (error) {
        console.warn('WebGPU initialization failed. Trying WebGL 2.', error);
        node = canvas();
      }
    }
    this.renderer ??= webgl(node, lost);
    this.canvas?.remove();
    this.canvas = node;
    this.viewport.prepend(node);
    this.controls = new CameraControls(node, () => this.redraw());
    node.ondblclick = (event) => {
      if (this.controls.mode !== 'orbit' || !this.mesh) return;
      const rect = node.getBoundingClientRect();
      const point = pickSurface(this.mesh, this.controls.camera,
        (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height,
        rect.width / rect.height, Number(this.cut.value));
      if (!point) return;
      this.camera.value = 'fly';
      this.changeCamera();
      point[2] += 64;
      this.controls.camera.target = point;
      this.controls.camera.pitch = 0;
    };
  }

  async load(buffer, radar) {
    this.clear('Preparing 3D map…');
    const id = this.loadId;
    try {
      const mesh = decodeMesh(buffer);
      if (!this.renderer) {
        this.pending ??= this.initialize().finally(() => { this.pending = null; });
        await this.pending;
      }
      if (id !== this.loadId) return;
      this.mesh = mesh;
      this.bounds = mapBounds(mesh.vertices, radar);
      this.scene = sceneUniforms(this.bounds);
      this.cut.min = this.bounds.low;
      this.cut.max = this.bounds.high;
      this.upload();
    } catch (error) {
      if (id === this.loadId) this.clear(error.message);
    }
  }

  upload() {
    this.renderer.upload(this.mesh);
    this.info.textContent = this.renderer.name + ' · ' +
      (this.mesh.indices.length / 3).toLocaleString('en-US') + ' triangles';
    this.root.classList.remove('scene-loading');
    this.status('');
    this.reset();
  }

  reset() {
    if (!this.bounds) return;
    this.camera.value = 'orbit';
    this.controls.reset(this.bounds);
    this.cut.value = this.cut.max;
    this.cut.oninput();
    this.changeCamera(false);
  }

  changeCamera(focus = true) {
    if (!this.bounds) return;
    const mode = this.camera.value.startsWith('pov:') ? 'pov' : this.camera.value;
    this.controls.switchTo(mode);
    this.viewport.classList.toggle('at-eye', mode !== 'orbit');
    this.cut.parentElement.hidden = mode === 'pov';
    for (const button of this.zoomButtons) button.hidden = mode === 'pov';
    this.markers.hidden = mode !== 'orbit';
    this.help.textContent = mode === 'pov'
      ? 'Approximate POV · Simplified players · No smoke or flashes'
      : mode === 'fly'
        ? 'Drag to look · WASD to fly · Q/E down/up · Shift for speed'
        : 'Drag to orbit · Shift-drag or two fingers to pan · Scroll or pinch to zoom · Double-click a floor to fly';
    if (focus) this.canvas.focus({ preventScroll: true });
    this.redraw();
  }

  // Only update the player list when participants change. A dead player's
  // option stays selected while seeking so the POV returns on a live frame.
  setFrame(players, previous = [], time = 0, selected = null) {
    this.players = players;
    this.previous = previous;
    this.time = time;
    for (const [id, tag] of this.tags) {
      if (players.some((p) => p.id === id)) continue;
      tag.button.remove();
      tag.option.remove();
      this.tags.delete(id);
    }
    for (const p of players) {
      let tag = this.tags.get(p.id);
      if (!tag) {
        const option = new Option('POV · ' + p.name, 'pov:' + p.id);
        this.camera.add(option);
        const button = document.createElement('button');
        const name = document.createElement('span');
        button.append(name);
        button.type = 'button';
        button.onclick = () => {
          this.camera.value = option.value;
          this.changeCamera();
        };
        this.markers.append(button);
        tag = { button, option, name };
        this.tags.set(p.id, tag);
      }
      const { button, option, name } = tag;
      const label = 'POV · ' + p.name;
      if (option.text !== label) option.text = label;
      if (name.textContent !== p.name) {
        button.title = label;
        button.setAttribute('aria-label', label);
        name.textContent = p.name;
      }
      button.classList.toggle('ct', p.side === 3);
      button.classList.toggle('selected', p.id === selected);
    }
    if (this.controls?.mode === 'pov' && !this.camera.value.startsWith('pov:')) this.changeCamera();
    this.redraw();
  }

  drawLabels(view, w, h) {
    const points = [];
    for (const p of this.players) {
      const tag = this.tags.get(p.id);
      const point = livePlayer(p) && p.z <= this.scene[35] &&
        project(view, { x: p.x, y: p.y, z: p.z + (p.crouched ? 54 : 72) });
      if (tag.button.hidden !== !point) tag.button.hidden = !point;
      if (point) points.push({ ...tag, x: point[0] * w, y: point[1] * h });
    }
    const occupied = points.map(({ x, y }) => ({ x: x - 6, y: y - 6, w: 12, h: 12 }));
    const widths = points.map(({ name }) => name.offsetWidth);
    points.forEach(({ x, y, button, name }, i) => {
      const box = placeLabel(x, y, widths[i], 20, occupied, w, h);
      occupied.push(box);
      const dx = box.x - x, dy = box.y - y;
      button.style.transform = 'translate(' + x + 'px,' + y + 'px)';
      name.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
      button.style.setProperty('--length', Math.hypot(dx + box.w / 2, dy + 10) + 'px');
      button.style.setProperty('--angle', Math.atan2(dy + 10, dx + box.w / 2) + 'rad');
    });
  }

  redraw() {
    if (!this.frame) this.frame = requestAnimationFrame((now) => {
      this.frame = 0;
      if (!this.renderer || !this.bounds) return;
      const { clientWidth: w, clientHeight: h } = this.viewport;
      if (!w || !h) return;
      const ratio = Math.min(devicePixelRatio, 2, 4096 / Math.max(w, h));
      const canvas = this.canvas;
      if (canvas.width !== Math.round(w * ratio)) canvas.width = Math.round(w * ratio);
      if (canvas.height !== Math.round(h * ratio)) canvas.height = Math.round(h * ratio);
      const dt = Math.min(.05, (now - (this.last ?? now)) / 1000);
      this.last = now;
      if (this.controls.advance(dt)) this.redraw();

      const pov = this.controls.mode === 'pov';
      const player = pov && this.players.find((p) => 'pov:' + p.id === this.camera.value);
      if (pov && (!player || !livePlayer(player))) {
        this.status('No live position for this player at this tick.');
        return;
      }
      if (!this.message.hidden) this.status('');
      const camera = pov ? playerView(player) : this.controls.camera;
      const view = projection(camera, w / h, this.bounds.span);
      this.scene.set(view);
      this.scene.set([...camera.target, Number(!camera.distance)], 40);
      this.scene[35] = pov ? this.bounds.high : Number(this.cut.value);
      this.north.style.transform = 'rotate(' + (camera.yaw - Math.PI / 2) + 'rad)';
      if (this.controls.mode === 'orbit') this.drawLabels(view, w, h);
      const actors = this.figures.build(this.players, this.previous, this.time, player?.id, this.scene[35]);
      this.renderer.draw(this.scene, actors);
    });
  }
}
