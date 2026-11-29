import { browser } from '$app/env';

export interface VisibleViewportOptions {
  /** Runs after every viewport change, after the CSS variables are updated. */
  onChange?: (viewport: { height: number; top: number; imeInset: number }) => void;
}

/**
 * Track the browser's visual viewport on a training surface.
 *
 * A native phone keyboard shortens the visual viewport without resizing the
 * layout viewport on most mobile browsers. Exposing the visible height and the
 * keyboard inset as CSS variables lets a training dock sit directly above the
 * system keyboard instead of underneath it.
 */
export function trackVisibleViewport(node: HTMLElement, options: VisibleViewportOptions = {}) {
  if (!browser || !window.visualViewport) return;
  const viewport = window.visualViewport;
  let frame = 0;

  const update = () => {
    frame = 0;
    const top = Math.max(0, viewport.offsetTop);
    const height = viewport.height;
    const imeInset = Math.max(0, window.innerHeight - height - top);
    node.style.setProperty('--visible-height', `${height}px`);
    node.style.setProperty('--visible-top', `${top}px`);
    node.style.setProperty('--ime-inset', `${imeInset}px`);
    options.onChange?.({ height, top, imeInset });
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };

  update();
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  return () => {
    if (frame) cancelAnimationFrame(frame);
    viewport.removeEventListener('resize', schedule);
    viewport.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
  };
}
