import {
  basis, chaseView, decodeMesh, mapBounds, offset, pickSurface, playerView, project, projection, radians, sceneUniforms,
} from './scene.js';
import { normalFov } from '../fov.js';
import { CameraControls } from './controls.js';
import { placeLabel } from '../map-labels.js';
import { Figures, livePlayer } from './players.js';
import { PlayerHud } from './player-hud.js';
import { webgpu } from './webgpu.js';
import { webgl } from './webgl.js';

// World coordinates, yaw and pitch for comparing the rendering modes.
const dustViews = {
  'a-site': [[1200, 2100, 290], 100, 18],
  'b-site': [[-1440, 2210, 245], 172, 18],
  mid: [[-510, 1070, 112], 87, 6],
};

const template = `
  <div class="scene-viewport">
    <div class="scene-scope" hidden><span></span></div>
    <span class="scene-crosshair" aria-hidden="true" hidden>
      <svg viewBox="0 0 16 16" stroke="#95ff20" stroke-width="2">
        <path d="M1 8h5m4 0h5M8 1v5m0 4v5"/>
      </svg>
    </span>
    <div class="scene-flash" aria-hidden="true"></div>
    <div class="scene-markers"></div>
    <div class="scene-hud" hidden></div>
    <div class="scene-tools">
      <select aria-label="3D camera">
        <option value="orbit">Orbit</option>
        <option value="fly">Free flight</option>
        <optgroup label="Fly to">
          <option value="a-site">A site</option>
          <option value="b-site">B site</option>
          <option value="mid">Mid</option>
        </optgroup>
      </select>
      <select class="scene-surface" aria-label="Map rendering" hidden>
        <option value="cs2">Local CS2</option>
        <option value="albedo">Albedo</option>
        <option value="lighting">Lighting</option>
        <option value="mesh">Geometry</option>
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
  <div class="scene-footer">
    <span></span>
    <label class="scene-fade" hidden><input type="checkbox" /> Flash fade</label>
    <label class="scene-chase" hidden><input type="checkbox" /> Third person</label>
    <label class="scene-players" hidden><input type="checkbox" /><span></span></label>
    <small></small>
  </div>
`;

export class MapViewer {
  figures = new Figures();
  players = [];
  tags = new Map();

  constructor(root, { replay = false } = {}) {
    this.root = root;
    this.replay = replay;
    root.innerHTML = template;
    const get = (selector) => root.querySelector(selector);
    this.viewport = get('.scene-viewport');
    this.markers = get('.scene-markers');
    this.camera = get('select');
    this.places = get('optgroup');
    this.places.remove();
    this.surface = get('.scene-surface');
    this.surface.onchange = () => this.changeSurface();
    this.cut = get('input');
    this.height = get('output');
    this.north = get('.scene-north svg');
    this.message = get('.scene-message');
    this.help = get('.scene-footer span');
    this.scope = get('.scene-scope');
    this.scopeLabel = get('.scene-scope span');
    this.crosshair = get('.scene-crosshair');
    if (replay) this.hud = new PlayerHud(get('.scene-hud'));
    this.flash = get('.scene-flash');
    this.fade = get('.scene-fade input');
    this.fade.checked = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.fade.onchange = () => this.redraw();
    this.chase = get('.scene-chase input');
    this.chase.onchange = () => {
      this.updateHelp();
      this.redraw();
    };
    this.playerLabel = get('.scene-players');
    this.playerToggle = get('.scene-players input');
    this.playerToggle.onchange = () => {
      this.updateHelp();
      this.redraw();
    };
    this.info = get('small');
    this.camera.onchange = () => {
      if (!this.flyTo(this.camera.value)) this.changeCamera();
    };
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
    this.cancelPlayers();
    this.cancelSurface();
    this.loadId = Symbol();
    this.root.classList.add('scene-loading');
    this.bounds = this.mesh = null;
    this.info.textContent = this.help.textContent = '';
    this.status(text);
    this.setFrame([]);
  }

  async recover(node) {
    if (this.canvas !== node) return;
    this.cancelPlayers();
    this.cancelSurface();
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

  async load(buffer, radar, map) {
    this.clear('Preparing 3D map…');
    this.local = map === 'de_dust2' && document.querySelector('meta[name="awpy-local-cs2"]')?.content === map;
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
    if (this.local) this.camera.append(this.places);
    else this.places.remove();
    const localPlayers = this.replay && this.renderer.supportsCS2;
    this.root.classList.toggle('local-scene', !!(this.local || localPlayers));
    this.surface.hidden = !this.local;
    this.surface.disabled = !this.renderer.supportsCS2;
    this.surface.value = this.local && this.renderer.supportsCS2 ? 'cs2' : 'mesh';
    this.root.classList.remove('scene-loading');
    this.status('');
    this.reset();
    this.changeSurface();
    if (localPlayers) this.loadPlayers();
  }

  cancelPlayers() {
    this.playerRequest?.abort();
    this.renderer?.unloadPlayers?.();
    this.playerLabel.hidden = true;
    this.playerToggle.checked = false;
    this.chase.checked = false;
    this.chase.parentElement.hidden = this.fade.parentElement.hidden = true;
    this.flash.style.opacity = '0';
    this.scope.hidden = true;
    this.crosshair.hidden = true;
    this.hud?.update(null);
  }

  async loadPlayers() {
    this.playerRequest = new AbortController();
    const { signal } = this.playerRequest;
    const text = this.playerLabel.querySelector('span');
    this.playerToggle.disabled = true;
    this.playerLabel.hidden = false;
    text.textContent = 'Loading CS2 players…';
    try {
      await this.renderer.loadPlayers(signal);
      if (signal.aborted) return;
      this.playerToggle.disabled = false;
      this.playerToggle.checked = true;
      text.textContent = 'CS2 players';
      this.playerLabel.title = 'Phoenix and SAS with estimated poses from local CS2 animations';
      this.updateHelp();
      this.redraw();
    } catch (error) {
      if (signal.aborted) return;
      this.cancelPlayers();
      this.playerLabel.hidden = false;
      text.textContent = 'CS2 players unavailable';
      this.playerLabel.title = 'Showing simplified players';
      console.warn('Using simplified players.', error);
      this.redraw();
    }
  }

  cancelSurface() {
    this.request?.abort();
    this.request = null;
    this.detailedTriangles = 0;
    this.renderer?.unloadCS2?.();
  }

  async changeSurface() {
    if (!this.mesh || !this.renderer) return;
    if (this.surface.value === 'mesh') {
      this.cancelSurface();
      this.info.textContent = this.renderer.name + ' · ' +
        (this.mesh.indices.length / 3).toLocaleString('en-US') + ' triangles';
      if (this.local && !this.renderer.supportsCS2)
        this.info.textContent = 'Local textures require WebGPU with BC compression';
      this.redraw();
      return;
    }
    // All three views use the same GPU data. A selection made during the
    // upload takes effect when it finishes without starting a second load.
    if (this.request) return;
    if (!this.detailedTriangles) {
      this.request = new AbortController();
      const { signal } = this.request;
      const progress = (pct) => { this.info.textContent = 'Loading local Dust II · ' + pct + '%'; };
      progress(0);
      try {
        const triangles = await this.renderer.loadCS2(signal, progress);
        if (signal.aborted) return;
        this.detailedTriangles = triangles;
        this.request = null;
      } catch (error) {
        if (signal.aborted) return;
        console.error(error);
        this.cancelSurface();
        this.surface.value = 'mesh';
        this.info.textContent = 'Local textures unavailable · Showing geometry';
        this.redraw();
        return;
      }
    }
    const mode = this.surface.value;
    const label = { cs2: 'Baked lighting', albedo: 'Unlit materials', lighting: 'Lighting only' }[mode];
    this.renderer.setCS2Mode(mode);
    this.info.textContent = 'CS2 · ' + label + ' · ' + this.detailedTriangles.toLocaleString('en-US') + ' triangles';
    this.redraw();
  }

  flyTo(place) {
    if (!this.local || !this.bounds || !Object.hasOwn(dustViews, place)) return false;
    const [target, yaw, pitch] = dustViews[place];
    this.camera.value = 'fly';
    this.cut.value = this.cut.max;
    this.cut.oninput();
    this.changeCamera();
    this.controls.camera = { target: [...target], yaw: yaw * radians, pitch: pitch * radians, distance: 0 };
    return true;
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
    this.updateHelp();
    if (focus) this.canvas.focus({ preventScroll: true });
    this.redraw();
  }

  updateHelp() {
    const mode = this.controls.mode;
    const figures = this.playerToggle.checked ? 'Estimated poses' : 'Simplified players';
    this.chase.parentElement.hidden = mode !== 'pov' || !this.playerToggle.checked;
    const follow = this.playerToggle.checked && this.chase.checked;
    this.fade.parentElement.hidden = mode !== 'pov' || follow;
    this.help.textContent = mode === 'pov'
      ? follow ? 'Estimated poses · POV near walls' : 'Approximate POV · ' + figures
      : mode === 'fly'
        ? 'Drag to look · WASD to fly · Q/E down/up · Shift for speed'
        : 'Drag to orbit · Shift-drag or two fingers to pan · Scroll or pinch to zoom · Double-click a floor to fly';
  }

  // Only update the player list when participants change. A dead player's
  // option stays selected while seeking so the POV returns on a live frame.
  setFrame(players, previous = [], time = 0, selected = null, timeline = null) {
    this.players = players;
    this.previous = previous;
    this.time = time;
    this.timeline = timeline;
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
      if (this.renderer.busy) return this.redraw();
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
      this.flash.style.opacity = '0';
      const live = player && livePlayer(player);
      this.hud?.update(live ? player : null, this.timeline);
      if (pov && !live) {
        this.scope.hidden = true;
        this.crosshair.hidden = true;
        this.status('No live position for this player at this tick.');
        return;
      }
      if (!this.message.hidden) this.status('');
      const chase = pov && this.playerToggle.checked && this.chase.checked && chaseView(this.mesh, player);
      const { players, previous, time, timeline } = this;
      const effects = timeline?.effects;
      const camera = chase || (pov ? playerView(player, effects) : this.controls.camera);
      const scoped = camera.fov < normalFov;
      this.scope.hidden = !scoped;
      this.crosshair.hidden = !pov || !!chase || scoped;
      if (scoped) {
        this.scope.style.setProperty('--radius', Math.min(w, h * 4 / 3) / 2 + 'px');
        const label = 'Scoped · ' + camera.fov + '°';
        if (this.scopeLabel.textContent !== label) this.scopeLabel.textContent = label;
      }
      const view = projection(camera, w / h, this.bounds.span);
      this.scene.set(view);
      const eye = offset(camera.target, basis(camera.yaw, camera.pitch).forward, -camera.distance);
      this.scene.set([...eye, Number(!camera.distance)], 40);
      this.scene[35] = pov || this.cut.value === this.cut.max ? 1e9 : Number(this.cut.value);
      this.north.style.transform = 'rotate(' + (camera.yaw - Math.PI / 2) + 'rad)';
      if (this.controls.mode === 'orbit') this.drawLabels(view, w, h);
      const cut = this.scene[35];
      const id = chase ? null : player?.id;
      if (id && this.fade.checked && !this.fade.parentElement.hidden)
        this.flash.style.opacity = String(.84 * (effects?.flashes.get(id) ?? 0));
      const replay = this.playerToggle.checked ? { players, previous, time, timeline, pov: id, scoped, cut } : null;
      const figures = replay ? [] : this.figures.build(players, previous, time, player?.id, cut);
      this.renderer.draw(this.scene, figures, replay, effects, time);
    });
  }
}
