// Focus a step's control even when it sits in a closed disclosure ("View as list"): the disclosure opens first.
export function focusControl(id: string): void {
  const el = document.getElementById(id);
  const around = el?.closest("details");
  if (around && !around.open) around.open = true;
  el?.focus();
}
/** focusControl once the control is on screen: a step just opened loads on demand, so it is looked for frame by frame (about a second). */
export function focusSoon(id: string, frames = 60): void {
  if (document.getElementById(id) || frames <= 0) { focusControl(id); return; }
  requestAnimationFrame(() => focusSoon(id, frames - 1));
}
