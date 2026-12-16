// The replay camera uses a horizontal angle on a 4:3 reference viewport.
// Both views read the same value at the same tick, including after a seek.
export const normalFov = 90;

export function fieldOfView(player, effects) {
  const fov = effects?.scopes?.get(player.id);
  return fov > 0 && fov < normalFov ? fov : normalFov;
}

export function cameraScale(fov, aspect) {
  // Use the reference width for the scope aperture. On a narrow screen
  // fit its entire horizontal extent instead of cropping the two sides.
  return Math.min(aspect, 4 / 3) / Math.tan(fov * Math.PI / 360);
}
