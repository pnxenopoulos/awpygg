import { prettyMap } from '../replay.js';

const mib = (bytes) => (bytes / 2 ** 20).toFixed(1) + ' MiB';

export class PackPanel {
  constructor(root, retry, cancel) {
    root.innerHTML = `
      <section class="pack-offer" aria-labelledby="pack-title" hidden>
        <h3 id="pack-title"></h3>
        <div>Map textures and lighting <span></span></div>
        <div>Players, weapons and animations <span></span></div>
        <p>Your browser can reuse these files across demos.</p>
        <footer>
          <button type="button">Use basic 3D</button>
          <button type="button" class="gold"></button>
        </footer>
      </section>
      <div class="pack-loading" hidden>
        <strong role="status"></strong>
        <span></span>
        <button type="button" title="Cancel and use basic 3D" aria-label="Cancel loading detailed 3D">×</button>
        <progress aria-label="Detailed 3D progress" max="100"></progress>
      </div>
      <button class="pack-retry" type="button" hidden></button>`;
    this.offer = root.querySelector('.pack-offer');
    this.loading = root.querySelector('.pack-loading');
    this.retry = root.querySelector('.pack-retry');
    this.retry.onclick = retry;
    this.loading.querySelector('button').onclick = cancel;
    this.title = this.loading.querySelector('strong');
    this.amount = this.loading.querySelector('span');
    this.bar = this.loading.querySelector('progress');
  }

  show(node) {
    for (const panel of [this.offer, this.loading, this.retry]) panel.hidden = panel !== node;
  }

  basic(failed = false) {
    this.retry.textContent = failed ? 'Detailed 3D unavailable · Retry' : 'Load detailed 3D';
    this.show(this.retry);
  }

  confirm(map, signal, mapBytes, playerBytes) {
    this.offer.querySelector('h3').textContent = 'Detailed 3D for ' + prettyMap(map);
    const [world, models] = this.offer.querySelectorAll('span');
    world.textContent = mapBytes ? mib(mapBytes) : 'Cached';
    models.textContent = playerBytes ? mib(playerBytes) : 'Cached';
    const [skip, accept] = this.offer.querySelectorAll('button');
    accept.textContent = 'Download · ' + mib(mapBytes + playerBytes);
    this.show(this.offer);
    return new Promise((resolve) => {
      const decline = () => finish(false);
      function finish(allowed) {
        skip.onclick = accept.onclick = null;
        signal.removeEventListener('abort', decline);
        resolve(allowed);
      }
      skip.onclick = decline;
      accept.onclick = () => finish(true);
      signal.addEventListener('abort', decline, { once: true });
    });
  }

  progress(title, amount = '', percent) {
    if (this.loading.hidden) this.show(this.loading);
    if (this.title.textContent !== title) this.title.textContent = title;
    if (this.amount.textContent !== amount) this.amount.textContent = amount;
    if (percent == null) this.bar.removeAttribute('value');
    else if (this.bar.value !== percent || !this.bar.hasAttribute('value')) this.bar.value = percent;
  }

  downloading(received, total) {
    if (received === total) this.progress('Verifying files…');
    else this.progress('Downloading', mib(received) + ' / ' + mib(total), Math.floor(100 * received / total));
  }
}
