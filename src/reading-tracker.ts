type Point = { x: number; y: number };
type Trace = Point & {
  id: number;
  passage: HTMLElement;
  startedAt: number;
  startWord: HTMLElement | null;
  intent: 'pending' | 'reading' | 'scrolling';
};

const pointAt = (event: PointerEvent): Point => ({ x: event.clientX, y: event.clientY });
const wordAt = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('[data-word]') : null;

export function formatReadingTime(elapsedMs: number) {
  const seconds = Math.floor(elapsedMs / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

export function createReadingTracker(onChange: () => void) {
  const words = new Set<number>();
  let startedAt: number | undefined;
  let tick: number | undefined;
  let trace: Trace | undefined;

  function record(word: HTMLElement | null, timestamp: number) {
    if (!word) return;
    const index = Number(word.dataset.word);
    if (!Number.isInteger(index) || words.has(index)) return;
    if (startedAt === undefined) {
      if (index !== 0) return;
      startedAt = timestamp;
      tick = window.setInterval(onChange, 250);
    }
    words.add(index);
    word.classList.add('tracked-word');
  }

  function begin(event: PointerEvent, passage: HTMLElement) {
    const startWord = wordAt(event.target);
    const timestamp = performance.now();
    trace = {
      ...pointAt(event), id: event.pointerId, passage, startedAt: timestamp, startWord,
      intent: event.pointerType === 'touch' ? 'pending' : 'reading',
    };
    if (trace.intent === 'reading') {
      record(startWord, timestamp);
      onChange();
    }
  }

  function follow(active: Trace, point: Point) {
    const dx = point.x - active.x;
    const dy = point.y - active.y;
    if (active.intent === 'pending') {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      active.intent = Math.abs(dy) > Math.abs(dx) ? 'scrolling' : 'reading';
      if (active.intent === 'reading') record(active.startWord, active.startedAt);
    }
    if (active.intent !== 'reading') return;
    // Sample the pointer's path without treating untouched words on other lines as read.
    const steps = Math.max(1, Math.min(96, Math.ceil(Math.hypot(dx, dy) / 6)));
    for (let step = 1; step <= steps; step++) {
      const word = wordAt(document.elementFromPoint(active.x + dx * step / steps, active.y + dy * step / steps));
      if (word && active.passage.contains(word)) record(word, performance.now());
    }
    active.x = point.x;
    active.y = point.y;
  }

  function move(event: PointerEvent) {
    if (trace?.id !== event.pointerId) return false;
    const previousCount = words.size;
    const samples = event.getCoalescedEvents?.() ?? [];
    for (const sample of [...samples, event]) follow(trace, pointAt(sample));
    if (words.size !== previousCount) onChange();
    return true;
  }

  function end(event: PointerEvent) {
    if (!move(event) || !trace) return false;
    if (trace.intent === 'pending') {
      record(trace.startWord, trace.startedAt);
      onChange();
    }
    trace = undefined;
    return true;
  }

  function cancel(pointerId?: number) {
    if (pointerId === undefined || trace?.id === pointerId) trace = undefined;
  }

  function reset() {
    window.clearInterval(tick);
    tick = startedAt = undefined;
    words.clear();
    cancel();
  }

  function snapshot() {
    if (startedAt === undefined) return;
    return { words: words.size, elapsedMs: performance.now() - startedAt };
  }

  function markWords(passage: HTMLElement) {
    for (const index of words) passage.querySelector(`[data-word="${index}"]`)?.classList.add('tracked-word');
  }

  function nextWord(passage: HTMLElement, wordCount: number) {
    for (let index = 0; index < wordCount; index++) {
      if (words.has(index)) continue;
      const word = passage.querySelector<HTMLElement>(`[data-word="${index}"]`);
      record(word, performance.now());
      word?.scrollIntoView({ block: 'nearest' });
      onChange();
      break;
    }
  }

  return { begin, move, end, cancel, reset, snapshot, markWords, nextWord };
}
