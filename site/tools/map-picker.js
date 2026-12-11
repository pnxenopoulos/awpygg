import { prettyMap } from '../replay.js';
import { attachTooltip } from '../tooltip.js';

export const toolMaps = [
  'de_ancient', 'de_anubis', 'de_cache', 'de_dust2',
  'de_inferno', 'de_mirage', 'de_nuke', 'de_train',
];

export function renderMapPicker(container, maps, selected, supportedMaps = maps) {
  for (const map of maps) {
    const name = prettyMap(map);
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'map';
    input.value = map;
    input.defaultChecked = map === selected;
    input.disabled = !supportedMaps.includes(map);
    const tile = document.createElement('span');
    const image = document.createElement('img');
    image.src = '../../assets/game/scenery/' + map + '.webp';
    image.alt = '';
    const caption = document.createElement('span');
    caption.textContent = name;
    tile.append(image, caption);
    label.append(input, tile);
    container.append(label);
    if (input.disabled) {
      const reason = name + ' is unavailable in the current win probability model.';
      input.setAttribute('aria-description', reason);
      label.tabIndex = 0;
      attachTooltip(label, reason);
    } else {
      attachTooltip(input, name);
    }
  }
}
