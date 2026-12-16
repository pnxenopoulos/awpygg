import {
  basis, chaseView, decodeMesh, mapBounds, offset, pickSurface, playerView, project, projection, radians, sceneUniforms,
} from './scene.js';
import { normalFov } from '../fov.js';
import { placeLabel } from '../map-labels.js';
import { CameraControls } from './controls.js';
import { Figures, livePlayer } from './players.js';
import { PlayerHud } from './player-hud.js';
import { Minimap } from './minimap.js';
import { webgpu } from './webgpu.js';
import { webgl } from './webgl.js';

// World coordinates, yaw and pitch for local Dust II shortcuts.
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
    <div class="scene-markers" role="group" aria-label="Players in free flight" hidden></div>
    <div class="scene-hud" hidden></div>
    <div class="scene-minimap" role="group" aria-label="Player minimap" hidden>
      <div class="mini-field"></div>
      <span class="mini-name" aria-hidden="true"></span>
    </div>
    <select class="scene-places" aria-label="Fly to" hidden>
      <option value="" disabled selected>Fly to…</option>
      <option value="a-site">A site</option>
      <option value="b-site">B site</option>
      <option value="mid">Mid</option>
    </select>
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
  followed = null;
  lastFollowed = null;

  constructor(root, { replay = false, onCameraChange } = {}) {
    this.root = root;
    this.replay = replay;
    root.innerHTML = template;
    const get = (selector) => root.querySelector(selector);
    this.viewport = get('.scene-viewport');
    this.markers = get('.scene-markers');
    this.actions = get('.scene-actions');
    this.onCameraChange = onCameraChange;
    this.places = get('.scene-places');
    if (replay) this.places.remove();
    else this.places.onchange = () => this.flyTo(this.places.value);
    this.cut = get('input');
    this.height = get('output');
    this.message = get('.scene-message');
    this.help = get('.scene-footer span');
    this.scope = get('.scene-scope');
    this.scopeLabel = get('.scene-scope span');
    this.crosshair = get('.scene-crosshair');
    if (replay) {
      this.hud = new PlayerHud(get('.scene-hud'));
      this.minimap = new Minimap(get('.scene-minimap'), (id) => this.follow(id));
    }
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
      else await (root.closest('#map-panel') ?? root).requestFullscreen();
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
    this.followed = this.lastFollowed = null;
    this.markers.replaceChildren();
    this.tags.clear();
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
      if (this.controls.mode !== 'fly' || !this.mesh) return;
      const rect = node.getBoundingClientRect();
      const point = pickSurface(this.mesh, this.controls.camera,
        (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height,
        rect.width / rect.height, Number(this.cut.value));
      if (!point) return;
      point[2] += 64;
      this.controls.camera.target = point;
      this.controls.camera.pitch = 0;
      this.redraw();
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
      this.minimap?.configure(map, radar);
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
    this.places.hidden = !this.local;
    const localPlayers = this.replay && this.renderer.supportsCS2;
    this.root.classList.toggle('local-scene', !!(this.local || localPlayers));
    this.root.classList.remove('scene-loading');
    this.status('');
    this.reset();
    this.loadSurface();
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
    this.renderer?.unloadCS2?.();
  }

  async loadSurface() {
    if (!this.local || !this.renderer.supportsCS2) {
      this.info.textContent = this.renderer.name + ' · ' +
        (this.mesh.indices.length / 3).toLocaleString('en-US') + ' triangles';
      if (this.local && !this.renderer.supportsCS2)
        this.info.textContent = 'Local textures require WebGPU with BC compression';
      this.redraw();
      return;
    }
    this.request = new AbortController();
    const { signal } = this.request;
    const progress = (pct) => { this.info.textContent = 'Loading local Dust II · ' + pct + '%'; };
    progress(0);
    try {
      const triangles = await this.renderer.loadCS2(signal, progress);
      if (signal.aborted) return;
      this.request = null;
      this.info.textContent = 'CS2 · Baked lighting · ' + triangles.toLocaleString('en-US') + ' triangles';
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      this.cancelSurface();
      this.info.textContent = 'Local textures unavailable · Showing geometry';
    }
    this.redraw();
  }

  flyTo(place) {
    if (!this.local || !this.bounds || !Object.hasOwn(dustViews, place)) return false;
    const [target, yaw, pitch] = dustViews[place];
    this.cut.value = this.cut.max;
    this.cut.oninput();
    this.changeCamera(null);
    this.controls.camera = { target: [...target], yaw: yaw * radians, pitch: pitch * radians, distance: 0 };
    return true;
  }

  reset() {
    if (!this.bounds) return;
    this.controls.reset(this.bounds);
    this.cut.value = this.cut.max;
    this.cut.oninput();
    this.changeCamera(null, false);
  }

  follow(id) {
    if (this.players.some((p) => p.id === id)) this.changeCamera(id);
  }

  toggleFlight() {
    this.changeCamera(this.followed ? null : this.lastFollowed);
  }

  changeCamera(id, focus = true) {
    if (!this.bounds) return;
    this.followed = id;
    if (id) this.lastFollowed = id;
    this.controls.switchTo(id ? 'pov' : 'fly');
    // Wait for the next free-flight frame before showing projected names.
    this.markers.hidden = true;
    this.places.value = '';
    this.cut.parentElement.hidden = !!id;
    for (const button of this.zoomButtons) button.hidden = !!id;
    this.minimap?.update(this.players, id, this.timeline);
    this.onCameraChange?.();
    this.updateHelp();
    if (focus) this.canvas.focus({ preventScroll: true });
    this.redraw();
  }

  updateHelp() {
    const player = this.players.find((p) => p.id === this.followed);
    const figures = this.playerToggle.checked ? 'Estimated poses' : 'Simplified players';
    this.chase.parentElement.hidden = !player || !this.playerToggle.checked;
    const chase = this.playerToggle.checked && this.chase.checked;
    this.fade.parentElement.hidden = !player || chase;
    this.help.textContent = player
      ? player.name + ' · ' + (chase ? 'Third person · POV near walls' : 'POV · ' + figures)
      : 'Drag to look · WASD to fly · Q/E down/up · Shift for speed';
  }

  setFrame(players, previous = [], time = 0, timeline = null) {
    this.players = players;
    this.previous = previous;
    this.time = time;
    this.timeline = timeline;
    // Keep a dead player selected across seeks, but release a departed player.
    if (this.lastFollowed && !players.some((p) => p.id === this.lastFollowed)) {
      this.lastFollowed = null;
      this.changeCamera(null, false);
      return;
    }
    this.minimap?.update(players, this.followed, timeline);
    this.redraw();
  }

  drawLabels(view, w, h, cut) {
    if (this.markers.hidden) this.markers.hidden = false;
    const points = [];
    for (const p of this.players) {
      if (!livePlayer(p) || p.z > cut) continue;
      const point = project(view, { x: p.x, y: p.y, z: p.z + (p.crouched ? 54 : 72) });
      if (!point) continue;
      let button = this.tags.get(p.id);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.append(document.createElement('span'));
        button.onclick = () => this.follow(p.id);
        this.markers.append(button);
        this.tags.set(p.id, button);
      }
      const name = button.firstElementChild;
      if (name.textContent !== p.name) {
        name.textContent = p.name;
        button.title = 'Follow ' + p.name;
      }
      button.classList.toggle('ct', p.side === 3);
      points.push({ button, name, x: point[0] * w, y: point[1] * h });
    }
    for (const [id, button] of this.tags) {
      if (points.some((p) => p.button === button)) continue;
      button.remove();
      this.tags.delete(id);
    }
    // Reserve the controls and minimap before spreading out clustered names.
    const occupied = points.map(({ x, y }) => ({ x: x - 6, y: y - 6, w: 12, h: 12 }));
    for (const node of [this.minimap.root, this.actions]) {
      if (!node.hidden) occupied.push({
        x: node.offsetLeft, y: node.offsetTop, w: node.offsetWidth, h: node.offsetHeight,
      });
    }
    const widths = points.map(({ name }) => name.offsetWidth);
    points.forEach(({ x, y, button, name }, i) => {
      const box = placeLabel(x, y, widths[i], 20, occupied, w, h);
      occupied.push(box);
      const dx = box.x - x, dy = box.y - y;
      button.style.left = x + 'px';
      button.style.top = y + 'px';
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
      const followed = this.followed;
      const player = pov && this.players.find((p) => p.id === followed);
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
      const cut = this.scene[35];
      if (this.replay && !pov) this.drawLabels(view, w, h, cut);
      const id = chase ? null : player?.id;
      if (id && this.fade.checked && !this.fade.parentElement.hidden)
        this.flash.style.opacity = String(.84 * (effects?.flashes.get(id) ?? 0));
      const replay = this.playerToggle.checked ? { players, previous, time, timeline, pov: id, scoped, cut } : null;
      const figures = replay ? [] : this.figures.build(players, previous, time, player?.id, cut);
      this.renderer.draw(this.scene, figures, replay, effects, time);
    });
  }
}
