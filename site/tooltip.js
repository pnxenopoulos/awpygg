// Place tooltips outside scrolling panels so table headers and timeline edges
// cannot clip them. The trigger keeps its normal click and keyboard behavior.
let bubble, owner, timer;
export function hideTooltip() {
  clearTimeout(timer);
  if (!owner) return;
  owner.removeAttribute('aria-describedby');
  owner = null;
  bubble.hidden = true;
}
function leave() {
  clearTimeout(timer);
  timer = setTimeout(hideTooltip, 120);
}
export function attachTooltip(trigger, content) {
  function show() {
    const body = typeof content === 'function' ? content() : content;
    if (!body) return;
    if (!bubble) {
      bubble = document.createElement('div');
      bubble.className = 'viewer-tooltip';
      bubble.id = 'viewer-tooltip';
      bubble.setAttribute('role', 'tooltip');
      bubble.onpointerenter = () => clearTimeout(timer);
      bubble.onpointerleave = leave;
      document.body.append(bubble);
      window.addEventListener('resize', hideTooltip);
      document.addEventListener(
        'scroll',
        (e) => {
          if (!bubble.contains(e.target)) hideTooltip();
        },
        true,
      );
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') hideTooltip();
      });
      document.addEventListener('pointerdown', (e) => {
        if (!owner?.contains(e.target) && !bubble.contains(e.target))
          hideTooltip();
      });
    }
    hideTooltip();
    owner = trigger;
    bubble.replaceChildren(body);
    bubble.hidden = false;
    trigger.setAttribute('aria-describedby', bubble.id);
    const rect = trigger.getBoundingClientRect();
    const left = rect.left + (rect.width - bubble.offsetWidth) / 2;
    const above = rect.top - bubble.offsetHeight - 6;
    bubble.style.left =
      Math.max(6, Math.min(left, innerWidth - bubble.offsetWidth - 6)) + 'px';
    bubble.style.top =
      (above >= 6
        ? above
        : Math.min(rect.bottom + 6, innerHeight - bubble.offsetHeight - 6)) +
      'px';
  }
  trigger.addEventListener('pointerenter', show);
  trigger.addEventListener('pointerleave', leave);
  trigger.addEventListener('focus', show);
  trigger.addEventListener('blur', hideTooltip);
  trigger.addEventListener('click', show);
  return show;
}
