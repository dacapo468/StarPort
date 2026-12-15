// Keep the track outside the scroller so its input cannot reach CodeMirror or PDF.js.
export function createVerticalScrollbar({ host, scroller, content, label, onCtrlWheel }) {
  if (!CSS.supports('selector(::-webkit-scrollbar)')) return { sync() {} };

  const track = document.createElement('div'), thumb = document.createElement('div');
  track.className = 'latex-scrollbar';
  track.hidden = true;
  track.tabIndex = 0;
  track.setAttribute('role', 'scrollbar');
  track.setAttribute('aria-label', label);
  track.setAttribute('aria-controls', scroller.id);
  track.setAttribute('aria-orientation', 'vertical');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuenow', '0');
  thumb.className = 'latex-scrollbar-thumb';
  track.append(thumb);
  host.classList.add('latex-scrollbar-host');
  host.append(track);
  scroller.classList.add('latex-scrollable');

  let drag = null, frame = null, thumbHeight = 0;
  const clamp = (value, max) => Math.min(max, Math.max(0, value));
  const maxScroll = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  function paint(top, ratio) {
    thumb.style.transform = `translate3d(0, ${top}px, 0)`;
    track.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  }

  function followPointer() {
    const rect = track.getBoundingClientRect();
    const travel = Math.max(0, rect.height - drag.thumbHeight);
    const top = clamp(drag.clientY - rect.top - drag.grabOffset, travel);
    const ratio = travel ? top / travel : 0;
    paint(top, ratio);
    const target = ratio * maxScroll();
    if (ratio === 1) {
      // Let the browser clamp to its exact bottom, including fractional layout pixels.
      scroller.scrollTop = scroller.scrollHeight;
    } else if (Math.abs(scroller.scrollTop - target) > (ratio ? 0.5 / devicePixelRatio : 0)) {
      scroller.scrollTop = target;
    }
  }

  function finish() {
    const { pointerId } = drag;
    drag = null;
    delete track.dataset.dragging;
    document.body.classList.remove('scrollbar-dragging');
    if (track.hasPointerCapture(pointerId)) track.releasePointerCapture(pointerId);
    sync();
  }

  function update() {
    frame = null;
    const rect = scroller.getBoundingClientRect(), bounds = host.getBoundingClientRect();
    const height = scroller.clientHeight, max = maxScroll();
    if (drag && (!height || !rect.width)) finish();
    track.hidden = !height || !rect.width || (!drag && !max);
    if (track.hidden) return;

    track.style.top = `${rect.top + scroller.clientTop - bounds.top}px`;
    track.style.right = `${bounds.right - rect.right}px`;
    track.style.height = `${height}px`;
    if (drag) {
      // CodeMirror's scroll anchor and unmeasured PDF pages may change the range while
      // the pointer is still. Reapply its ratio before paint, with the thumb size frozen.
      followPointer();
      sync();
      return;
    }
    const trackHeight = track.getBoundingClientRect().height;
    thumbHeight = Math.max(Math.min(32, trackHeight / 2), trackHeight * height / scroller.scrollHeight);
    thumb.style.height = `${thumbHeight}px`;
    const ratio = clamp(scroller.scrollTop / max, 1);
    paint((trackHeight - thumbHeight) * ratio, ratio);
  }

  function sync() {
    if (frame === null) frame = requestAnimationFrame(update);
  }

  track.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = thumb.getBoundingClientRect();
    track.setPointerCapture(event.pointerId);
    drag = {
      pointerId: event.pointerId,
      clientY: event.clientY,
      thumbHeight: rect.height,
      grabOffset: event.clientY >= rect.top && event.clientY <= rect.bottom
        ? event.clientY - rect.top : rect.height / 2
    };
    track.dataset.dragging = '';
    document.body.classList.add('scrollbar-dragging');
    followPointer();
    sync();
  });
  function move(event) {
    event.stopPropagation();
    drag.clientY = event.clientY;
    followPointer();
  }
  track.addEventListener('pointermove', event => {
    if (drag?.pointerId === event.pointerId) move(event);
  });
  track.addEventListener('pointerup', event => {
    if (drag?.pointerId !== event.pointerId) return;
    move(event);
    finish();
  });
  for (const name of ['pointercancel', 'lostpointercapture']) {
    track.addEventListener(name, event => {
      if (drag?.pointerId === event.pointerId) finish();
    });
  }
  for (const name of ['click', 'dblclick']) {
    track.addEventListener(name, event => { event.preventDefault(); event.stopPropagation(); });
  }

  track.addEventListener('wheel', event => {
    if (event.ctrlKey) {
      onCtrlWheel?.(event);
      return;
    }
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
    scroller.scrollBy({ top: (event.shiftKey ? 0 : event.deltaY) * unit,
      left: (event.deltaX || (event.shiftKey ? event.deltaY : 0)) * unit });
  }, { passive: false });
  track.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const { scrollTop, clientHeight, scrollHeight } = scroller;
    const positions = { ArrowUp: scrollTop - 40, ArrowDown: scrollTop + 40, PageUp: scrollTop - clientHeight,
      PageDown: scrollTop + clientHeight, Home: 0, End: scrollHeight };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    scroller.scrollTop = positions[event.key];
  });

  scroller.addEventListener('scroll', sync, { passive: true });
  const resize = new ResizeObserver(sync);
  for (const element of [scroller, content, host]) resize.observe(element);
  sync();
  return { sync };
}
