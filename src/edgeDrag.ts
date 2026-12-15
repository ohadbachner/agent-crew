import type { MouseEvent, PointerEvent } from "react";

type Pointer = PointerEvent<HTMLButtonElement>;

// Keep the original grab point. clientY changes as the native window moves.
export function edgeDrag(move: (top: number, save: boolean) => void, open: () => void) {
  let press: { id: number; x: number; y: number; offset: number } | null = null;
  let dragged = false;

  function update(e: Pointer, released: boolean) {
    if (press?.id !== e.pointerId) return;
    if (Math.hypot(e.screenX - press.x, e.screenY - press.y) >= 4) dragged = true;
    if (dragged) move(e.screenY - press.offset, released);
    if (released) press = null;
  }

  function cancel(e: Pointer) {
    if (press?.id !== e.pointerId) return;
    if (dragged) move(press.y - press.offset, false);
    press = null;
  }

  return {
    onPointerDown(e: Pointer) {
      if (!e.isPrimary || e.button !== 0) return;
      dragged = false;
      press = { id: e.pointerId, x: e.screenX, y: e.screenY, offset: e.clientY };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: Pointer) => update(e, false),
    onPointerUp: (e: Pointer) => update(e, true),
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
    onClick(e: MouseEvent<HTMLButtonElement>) {
      // A captured drag may still synthesize a click. Keyboard activation has detail 0.
      if (!dragged || e.detail === 0) open();
    },
  };
}
