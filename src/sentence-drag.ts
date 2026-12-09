type Drag = {
  pointer: number;
  startY: number;
  y: number;
  item: HTMLLIElement;
  from: number;
  to: number;
  preview?: HTMLElement;
};

export function enableSentenceDrag(
  dialog: HTMLDialogElement,
  list: HTMLOListElement,
  onMove: (from: number, to: number) => void,
  onStart: () => void,
) {
  let drag: Drag | undefined;
  let indicator: HTMLElement | undefined;
  let frame = 0;

  function clearIndicator() {
    indicator?.classList.remove('sequence-drop-before', 'sequence-drop-after');
    indicator = undefined;
  }

  function positionDrag(active: Drag) {
    const bounds = list.getBoundingClientRect();
    const rows = [...list.children].filter(row => row !== active.item) as HTMLElement[];
    const before = rows.findIndex(row => {
      const { top, height } = row.getBoundingClientRect();
      return active.y < top + height / 2;
    });
    active.to = before < 0 ? rows.length : before;
    clearIndicator();
    indicator = rows[before < 0 ? rows.length - 1 : before];
    indicator?.classList.add(before < 0 ? 'sequence-drop-after' : 'sequence-drop-before');
    if (active.preview) {
      active.preview.style.top = `${Math.max(bounds.top + 4, Math.min(active.y - 22, bounds.bottom - active.preview.offsetHeight - 4))}px`;
    }
  }

  function updateDrag() {
    if (!drag?.preview || !list.isConnected || !dialog.open) {
      finishDrag();
      return;
    }
    const bounds = list.getBoundingClientRect();
    const edge = Math.min(42, bounds.height / 3);
    const top = drag.y - bounds.top;
    const bottom = bounds.bottom - drag.y;
    if (top < edge) list.scrollTop -= Math.min(15, (edge - top) / 3);
    else if (bottom < edge) list.scrollTop += Math.min(15, (edge - bottom) / 3);
    positionDrag(drag);
    frame = requestAnimationFrame(updateDrag);
  }

  function finishDrag(event?: PointerEvent) {
    if (!drag || (event && drag.pointer !== event.pointerId)) return;
    const active = drag;
    drag = undefined;
    cancelAnimationFrame(frame);
    clearIndicator();
    active.preview?.remove();
    active.item.classList.remove('sequence-lifted');
    if (list.hasPointerCapture(active.pointer)) list.releasePointerCapture(active.pointer);
    if (!event || !active.preview) return;
    const bounds = list.getBoundingClientRect();
    if (event.clientX < bounds.left - 20 || event.clientX > bounds.right + 20
      || event.clientY < bounds.top - 20 || event.clientY > bounds.bottom + 20) return;
    onMove(active.from, active.to);
  }

  list.addEventListener('pointerdown', event => {
    if (drag || !event.isPrimary || event.button !== 0) return;
    const grip = (event.target as Element).closest('.sequence-grip');
    const item = grip?.closest('li');
    if (!item || list.children.length < 2) return;
    const from = [...list.children].indexOf(item);
    drag = { pointer: event.pointerId, startY: event.clientY, y: event.clientY, item, from, to: from };
    list.setPointerCapture(event.pointerId);
  });
  list.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    drag.y = event.clientY;
    if (drag.preview || Math.abs(drag.y - drag.startY) < 6) return;
    onStart();
    const sentence = drag.item.querySelector<HTMLElement>('.sequence-sentence')!;
    const bounds = drag.item.getBoundingClientRect();
    const preview = document.createElement('span');
    preview.className = 'sequence-drag-preview';
    preview.textContent = sentence.textContent;
    preview.lang = sentence.lang;
    preview.setAttribute('aria-hidden', 'true');
    preview.style.left = `${bounds.left + 8}px`;
    preview.style.width = `${Math.min(340, bounds.width - 16)}px`;
    drag.preview = preview;
    drag.item.classList.add('sequence-lifted');
    dialog.append(preview);
    updateDrag();
  });
  list.addEventListener('touchmove', event => {
    // Suppress compatibility gestures while the grip owns the touch.
    if (drag && event.cancelable) event.preventDefault();
  }, { passive: false });
  list.addEventListener('pointerup', event => {
    if (drag?.pointer === event.pointerId && drag.preview) {
      drag.y = event.clientY;
      positionDrag(drag);
    }
    finishDrag(event);
  });
  list.addEventListener('pointercancel', event => {
    if (drag?.pointer === event.pointerId) finishDrag();
  });
  list.addEventListener('lostpointercapture', event => {
    if (drag?.pointer === event.pointerId) finishDrag();
  });
  dialog.addEventListener('close', () => finishDrag(), { once: true });
}
