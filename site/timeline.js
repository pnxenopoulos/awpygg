import { attachTooltip, hideTooltip } from './tooltip.js';
import { itemUrl } from './equipment.js';
import { timecode } from './replay.js';

const outcomes = './assets/game/outcomes/';
const utility = {
  flashbang: ['Flashbang detonation', 'flashbang', 'a flashbang'],
  he: ['HE detonation', 'hegrenade', 'an HE grenade'],
  fire: ['Fire ignited', 'inferno', 'a fire grenade'],
  smoke: ['Smoke deployed', 'smokegrenade', 'a smoke grenade'],
  decoy: ['Decoy detonation', 'decoy', 'a decoy grenade'],
};
export const phaseNames = { freeze: 'Freeze time', planted: 'Bomb planted' };

export function symbol(url) {
  const icon = document.createElement('i');
  icon.className = 'game-symbol';
  icon.setAttribute('aria-hidden', 'true');
  icon.style.setProperty('--glyph', 'url("' + url + '")');
  return icon;
}

export function outcomeIcon(reason) {
  const name =
    {
      1: 'bomb',
      7: 'defuse',
      8: 'kill',
      9: 'kill',
      11: 'rescue',
      12: 'time',
      13: 'time',
      17: 'surrender',
      18: 'surrender',
      19: 'bomb',
      20: 'rescue',
    }[reason] ?? 'win';
  if (reason !== 10) return symbol(outcomes + name + '.svg');
  const draw = document.createElement('span');
  draw.textContent = '=';
  return draw;
}

function playerName(name, side) {
  const span = document.createElement('span');
  const color = { terrorist: 't', 'counter-terrorist': 'ct' }[side];
  span.className = 'event-player' + (color ? ' ' + color : '');
  span.textContent = name;
  return span;
}

function roundEvents(round, bursts) {
  const events = round.events.map((e) => {
    if (e.kind === 'kill') {
      const color =
        { terrorist: 't', 'counter-terrorist': 'ct' }[e.side] ?? 'neutral';
      return {
        tick: e.tick,
        category: 'combat',
        kind: 'kill ' + color,
        url: outcomes + 'kill.svg',
        actor: e.actor || 'World',
        side: e.side,
        action: ' killed ',
        target: e.target || 'unknown player',
        targetSide: e.target_side,
      };
    }
    const defuse = e.kind === 'defuse';
    const site = ['A', 'B'].includes(e.site) ? ' at ' + e.site : '';
    return {
      tick: e.tick,
      category: 'combat',
      kind: e.kind,
      url: outcomes + (defuse ? 'defuse' : 'bomb') + '.svg',
      actor: e.actor || 'Player',
      side: defuse ? 'counter-terrorist' : 'terrorist',
      action: (defuse ? ' defused the bomb' : ' planted the bomb') + site,
    };
  });
  for (const e of bursts) {
    const info = utility[e.kind];
    if (info)
      events.push({
        tick: e.tick,
        category: 'utility',
        kind: e.kind,
        url: itemUrl(info[1]),
        actor: e.actor,
        side: e.side,
        action: e.actor ? ' threw ' + info[2] : info[0],
        phase: e.actor ? info[0] : '',
      });
  }
  return events.sort((a, b) => a.tick - b.tick);
}

export class EventTimeline {
  constructor(track, bands, jump) {
    this.track = track;
    this.bands = bands;
    this.jump = jump;
    this.menu = document.createElement('dialog');
    this.menu.className = 'event-picker';
    this.menu.setAttribute('aria-label', 'Choose a nearby event');
    document.body.append(this.menu);
    this.menu.onclick = (event) => {
      if (event.target === this.menu) this.menu.close();
    };
    this.observer = new ResizeObserver((entries) => {
      const width = Math.round(entries[0].contentRect.width);
      if (width > 0 && width !== this.width) {
        this.width = width;
        if (this.round) this.layout();
      }
    });
    this.observer.observe(track);
  }

  setRound(round, bursts, phases, rate, start) {
    this.round = round;
    this.rate = rate;
    this.start = start;
    this.events = roundEvents(round, bursts).filter((e) => e.tick >= start);
    this.bands.replaceChildren();
    for (const phase of phases) {
      const left = Math.max(phase.start, start);
      if (phase.end <= left) continue;
      const band = document.createElement('span');
      band.className = 'phase-band ' + phase.kind;
      band.style.left = this.percent(left) + '%';
      band.style.width =
        this.percent(phase.end) - this.percent(left) + '%';
      band.title = phaseNames[phase.kind];
      this.bands.append(band);
    }
    this.width = this.track.clientWidth;
    this.layout();
  }

  percent(tick) {
    const duration = Math.max(1, this.round.end_tick - this.start);
    return (100 * (tick - this.start)) / duration;
  }

  describe(event) {
    const line = document.createElement('span');
    line.className = 'event-description';
    const time = document.createElement('small');
    time.textContent =
      timecode((event.tick - this.start) / this.rate) +
      (event.phase ? ' · ' + event.phase : '') +
      ' · ';
    line.append(time);
    if (event.actor) line.append(playerName(event.actor, event.side));
    line.append(event.action);
    if (event.target) line.append(playerName(event.target, event.targetSide));
    return line;
  }

  choose(events) {
    if (events.length === 1) return this.jump(events[0].tick);
    hideTooltip();
    const heading = document.createElement('h2');
    heading.textContent = 'Nearby events';
    const close = document.createElement('button');
    close.className = 'event-dismiss';
    close.textContent = 'Close';
    close.onclick = () => this.menu.close();
    this.menu.replaceChildren(heading, close);
    for (const event of events) {
      const button = document.createElement('button');
      button.className = 'event-choice ' + event.kind;
      button.append(symbol(event.url), this.describe(event));
      button.onclick = () => {
        this.menu.close();
        this.jump(event.tick);
      };
      this.menu.append(button);
    }
    this.menu.showModal();
  }

  layout() {
    hideTooltip();
    this.track.replaceChildren();
    let rows = 0;
    for (const category of ['combat', 'utility']) {
      const lanes = [[], []];
      for (const event of this.events.filter((e) => e.category === category)) {
        const x = Math.max(
          10,
          Math.min(
            this.width - 10,
            (this.width * this.percent(event.tick)) / 100,
          ),
        );
        const lane = lanes.find((row) => !row.length || x - row.at(-1).x >= 23);
        if (lane) lane.push({ x, events: [event] });
        else {
          const nearest =
            lanes[0].at(-1).x > lanes[1].at(-1).x ? lanes[0] : lanes[1];
          nearest.at(-1).events.push(event);
        }
      }
      for (const lane of lanes.filter((row) => row.length)) {
        for (const group of lane) {
          const first = group.events[0];
          const marker = document.createElement('button');
          marker.className = 'event-mark ' + first.kind;
          marker.style.left = group.x + 'px';
          marker.style.top = rows * 16 + 'px';
          marker.append(symbol(first.url));
          if (group.events.length > 1) {
            const count = document.createElement('sup');
            count.textContent = group.events.length;
            marker.append(count);
          }
          const lines = group.events.map((e) => this.describe(e));
          marker.setAttribute(
            'aria-label',
            lines.map((line) => line.textContent).join(' · '),
          );
          attachTooltip(marker, () => {
            const content = document.createDocumentFragment();
            content.append(...lines);
            return content;
          });
          marker.onclick = () => this.choose(group.events);
          this.track.append(marker);
        }
        rows++;
      }
    }
    this.track.parentElement.style.setProperty(
      '--event-height',
      rows * 16 + 12 + 'px',
    );
  }
}
