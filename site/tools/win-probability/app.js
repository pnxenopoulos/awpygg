import { renderMapPicker, toolMaps } from '../map-picker.js';
import { attachTooltip, hideTooltip } from '../../tooltip.js';
import { prettyMap, timecode } from '../../replay.js';
import { fetchProbabilityModel } from '../../win-probability.js';
import { estimateScenario, phaseSeconds } from './scenario.js';
import { encodeScenario, decodeScenario } from './share.js';
import { makeRoster } from './roster.js';

const $ = (id) => document.getElementById(id);
const form = $('scenario');
const roster = makeRoster($('teams'));
const share = $('share-scenario');
let scenario;
const clock = $('seconds');
const clocks = { live: 90, planted: 30 };
let phase = 'live',
  model,
  previousDuration = 0;
const defuse = $('defuse');
for (let i = 0; i < 5; i++) defuse.add(new Option('CT ' + (i + 1), i));

function updateFields(target, players) {
  const selectedPhase = form.elements.namedItem('round-phase').value;
  if (selectedPhase !== phase) {
    clocks[phase] = clock.valueAsNumber;
    phase = selectedPhase;
    clock.max = phaseSeconds[phase];
    clock.value = clocks[phase];
  }
  const planted = phase === 'planted';
  $('clock-label').textContent = planted ? 'Bomb time left' : 'Round time left';
  $('clock-current').textContent = timecode(clock.valueAsNumber);
  $('clock-max').textContent = timecode(Number(clock.max));
  clock.setAttribute('aria-valuetext', clock.value + ' seconds remaining');
  const details = $('planted-fields');
  details.hidden = details.disabled = !planted;
  for (let i = 0; i < 5; i++) {
    const option = defuse.options[i + 1];
    option.text =
      'CT ' + (i + 1) + (players[i].kit ? ' · kit (5 s)' : ' · no kit (10 s)');
    option.disabled = !(players[i].hp > 0);
  }
  if (defuse.selectedOptions[0].disabled) defuse.value = '';
  const defuser = planted && defuse.value !== '' ? Number(defuse.value) : null;
  const duration = defuser === null ? 0 : players[defuser].kit ? 5 : 10;
  const seconds = $('defuse-left');
  $('defuse-field').hidden = seconds.disabled = !duration;
  if (duration) {
    seconds.min = Math.max(
      0.1,
      duration - (phaseSeconds.planted - clock.valueAsNumber),
    );
    seconds.max = duration;
    if (duration !== previousDuration || target === defuse)
      seconds.value = duration;
    if (target === clock && Number(seconds.value) < Number(seconds.min))
      seconds.value = seconds.min;
  }
  previousDuration = duration;
  return defuser;
}

const errorHints = new WeakMap();
let currentError;
function explainError(control, message) {
  if (
    control === currentError &&
    (!control || control.dataset.error === message)
  )
    return;
  if (currentError) {
    hideTooltip();
    delete currentError.dataset.error;
    currentError.removeAttribute('aria-invalid');
    if (currentError === $('message')) currentError.removeAttribute('tabindex');
  }
  currentError = control;
  if (!control) return;
  control.dataset.error = message;
  if (control === $('message')) control.tabIndex = 0;
  else control.setAttribute('aria-invalid', 'true');
  if (!errorHints.has(control)) {
    errorHints.set(
      control,
      attachTooltip(control, () => control.dataset.error),
    );
  }
  const rect = control.getBoundingClientRect();
  if (rect.bottom > 0 && rect.top < innerHeight) errorHints.get(control)();
}

function display(chance, message, errorControl) {
  const ct = Math.round(1000 * chance);
  const ready = Number.isFinite(chance);
  $('ct-chance').textContent = ready ? (ct / 10).toFixed(1) + '%' : '—';
  $('t-chance').textContent = ready ? ((1000 - ct) / 10).toFixed(1) + '%' : '—';
  const bar = document.querySelector('.prob-bar');
  bar.hidden = !ready;
  if (ready) bar.firstElementChild.style.width = ct / 10 + '%';
  $('message').textContent = message;
  explainError(errorControl, message);
}

function calculate(target) {
  share.disabled = true;
  $('share-status').textContent = '';
  $('scenario-link').hidden = true;
  const players = roster.read();
  const defuser = updateFields(target, players);
  if (!model) return;
  const invalid = form.querySelector('input:invalid');
  if (invalid) {
    $('caption').textContent = '';
    display(
      null,
      (invalid.getAttribute('aria-label') ||
        invalid.labels[0].textContent.trim()) +
        '. ' +
        invalid.validationMessage,
      invalid,
    );
    return;
  }
  const map = form.elements.namedItem('map').value;
  const seconds = clock.valueAsNumber;
  const alive = (side) =>
    players.filter((p) => p.side === side && p.hp > 0).length;
  $('caption').textContent = [
    prettyMap(map),
    alive(3) + 'v' + alive(2),
    phase === 'planted' ? 'Site ' + $('site').value : 'Before plant',
    seconds + 's left',
  ].join(' · ');
  try {
    scenario = {
      map,
      players,
      phase,
      seconds,
      site: $('site').value,
      defuser,
      defuseLeft: Number($('defuse-left').value),
      clocks: { ...clocks, [phase]: seconds },
    };
    const result = estimateScenario(model, scenario);
    display(result.ct, result.note);
    share.disabled = false;
  } catch (error) {
    const hp =
      target?.name === 'hp' ? target : form.querySelector('input[name="hp"]');
    display(null, error.message, hp);
  }
}
share.onclick = async () => {
  const current = scenario;
  const link = new URL('./', location.href);
  link.hash = encodeScenario(current);
  try {
    await navigator.clipboard.writeText(link.href);
    if (scenario === current)
      $('share-status').textContent = 'Scenario link copied.';
  } catch {
    if (scenario !== current) return;
    const field = $('scenario-link');
    field.value = link.href;
    field.hidden = false;
    field.select();
    $('share-status').textContent = 'Copy the selected link.';
  }
};

function restore(saved) {
  roster.set(saved.players);
  Object.assign(clocks, saved.clocks);
  phase = saved.phase;
  form.elements.namedItem('round-phase').value = phase;
  clock.max = phaseSeconds[phase];
  clock.value = clocks[phase];
  $('site').value = saved.site;
  defuse.value = saved.defuser ?? '';
  // Establish the kit-dependent constraints before restoring a partial defuse.
  updateFields(null, saved.players);
  if (saved.defuser !== null) $('defuse-left').value = saved.defuseLeft;
}

window.addEventListener('hashchange', () => location.reload());
form.oninput = (e) => calculate(e.target);
form.onsubmit = (e) => e.preventDefault();
try {
  model = await fetchProbabilityModel('win');
  const terms = Object.keys(model.phases.bomb_not_planted.coefficients);
  const supportedMaps = terms
    .filter((key) => key.startsWith('map='))
    .map((key) => key.slice(4));
  const defaultMap = supportedMaps.includes('de_mirage')
    ? 'de_mirage'
    : supportedMaps[0];
  const maps = [...new Set([...toolMaps, ...supportedMaps])];
  let saved;
  if (location.hash) {
    try {
      saved = decodeScenario(location.hash.slice(1), supportedMaps);
    } catch {
      // Leave all inputs at defaults if any part of the link is invalid.
    }
  }
  renderMapPicker(
    $('map-options'),
    maps,
    saved?.map ?? defaultMap,
    supportedMaps,
  );
  if (saved) restore(saved);
  calculate();
  if (location.hash && !saved)
    $('share-status').textContent =
      'Invalid or unsupported link. Showing the default scenario.';
} catch {
  display(
    null,
    'Could not load the win probability model. Reload the page to try again.',
    $('message'),
  );
}
