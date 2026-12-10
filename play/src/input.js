// input.js — port of ArmadaView.swift's gesture handling for the browser.
//   one finger / left mouse drag  = move the camera over the sea (or drag a ship during placement)
//   two fingers                   = orbit + pinch zoom
//   right mouse / shift-drag      = orbit;  mouse wheel = zoom
//   tap / click                   = act on the board

const TAP_SLOP = 10; // points before a press becomes a pan (UIPanGestureRecognizer's hysteresis)

export function attachInput(canvas, renderer, onFirstGesture) {
  const pointers = new Map();
  let mode = null;          // 'pan' | 'ship' | 'orbit' | 'pinch'
  let start = null;         // first pointer: { x, y, t }
  let last = null;
  let pinch = null;         // { dist, mid }
  const size = () => [canvas.clientWidth, canvas.clientHeight];
  const local = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    onFirstGesture();
    canvas.setPointerCapture(e.pointerId);
    const p = local(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 1) {
      start = { x: p[0], y: p[1], t: performance.now(), orbit: e.button === 2 || e.shiftKey };
      last = p;
      mode = null;
    } else if (pointers.size === 2) {
      if (mode === 'ship') renderer.endDrag();
      const [a, b] = [...pointers.values()];
      pinch = { dist: Math.hypot(a[0] - b[0], a[1] - b[1]), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
      mode = 'pinch';
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const p = local(e);
    pointers.set(e.pointerId, p);
    const [w, h] = size();
    if (mode === 'pinch' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (pinch.dist > 0 && dist > 0) renderer.camera.zoom(dist / pinch.dist);
      renderer.camera.orbit(mid[0] - pinch.mid[0], mid[1] - pinch.mid[1]);
      pinch = { dist, mid };
      return;
    }
    if (pointers.size !== 1 || !start) return;
    if (mode === null) {
      if (Math.hypot(p[0] - start.x, p[1] - start.y) < TAP_SLOP) return;
      if (start.orbit) {
        mode = 'orbit';
      } else if (renderer.beginDrag(start.x, start.y, w, h)) {
        mode = 'ship';
        canvas.classList.add('dragging');
        renderer.drag(p[0], p[1], w, h);
      } else {
        mode = 'pan';
        canvas.classList.add('dragging');
      }
      last = [start.x, start.y];
    }
    const dx = p[0] - last[0], dy = p[1] - last[1];
    last = p;
    if (mode === 'ship') renderer.drag(p[0], p[1], w, h);
    else if (mode === 'pan') renderer.camera.pan(dx, dy, w, h);
    else if (mode === 'orbit') renderer.camera.orbit(dx, dy);
  });

  const end = (e) => {
    if (!pointers.has(e.pointerId)) return;
    const p = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (mode === 'ship') renderer.endDrag();
    if (pointers.size === 0) {
      if (mode === null && start && e.type === 'pointerup') {
        const [w, h] = size();
        renderer.handleTap(p[0], p[1], w, h);
      }
      mode = null;
      start = null;
      canvas.classList.remove('dragging');
    } else if (pointers.size === 1) {
      // One finger lifted from a pinch: carry on without acting.
      mode = 'done';
    }
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const scale = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
    renderer.camera.zoom(scale);
  }, { passive: false });
}
