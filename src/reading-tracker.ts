type Point = { x: number; y: number };
type Trace = Point & {
  id: number;
  passage: HTMLElement;
  reachBelow: number;
  startedAt: number;
  startWord: HTMLElement | null;
  intent: 'pending' | 'reading' | 'scrolling';
};

const pointAt = (event: PointerEvent): Point => ({ x: event.clientX, y: event.clientY });
const wordAt = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('[data-word]') : null;

function wordNear(passage: HTMLElement, { x, y }: Point, reachBelow: number) {
  // A finger under a line can overlap the top of the next line's hit area.
  const wordAbove = wordAt(document.elementFromPoint(x, y - reachBelow));
  if (wordAbove && passage.contains(wordAbove)) return wordAbove;
  // Keep the first line tappable at the top without falling through to a
  // different line when the projected point is between words.
  if (y - reachBelow >= passage.getBoundingClientRect().top) return null;
  const directWord = wordAt(document.elementFromPoint(x, y));
  return directWord && passage.contains(directWord) ? directWord : null;
}

export function formatReadingTime(elapsedMs: number) {
  const seconds = Math.floor(elapsedMs / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

export function createReadingTracker(onChange: () => void) {
  const words = new Set<number>();
  let startedAt: number | undefined;
  let tick: number | undefined;
  let trace: Trace | undefined;
  let lastWord: number | undefined;

  function record(passage: HTMLElement, word: HTMLElement | null, timestamp: number) {
    if (!word || !passage.contains(word)) return;
    const index = Number(word.dataset.word);
    if (!Number.isInteger(index)) return;
    if (startedAt === undefined) {
      if (index !== 0) return;
      startedAt = timestamp;
      tick = window.setInterval(onChange, 250);
    }
    // A single missed word between two forward hits is likely a tracking gap.
    if (lastWord !== undefined && index === lastWord + 2 && !words.has(index - 1)) {
      const skipped = passage.querySelector(`[data-word="${index - 1}"]`);
      if (skipped) {
        words.add(index - 1);
        skipped.classList.add('tracked-word');
      }
    }
    lastWord = index;
    if (words.has(index)) return;
    words.add(index);
    word.classList.add('tracked-word');
  }

  function begin(event: PointerEvent, passage: HTMLElement) {
    const point = pointAt(event);
    const lineHeight = parseFloat(getComputedStyle(passage).lineHeight);
    const firstWord = passage.querySelector('[data-word="0"]');
    const wordHeight = firstWord?.getClientRects()[0]?.height ?? lineHeight;
    // Shift toward the space below each line while keeping word centers tappable.
    const reachBelow = Math.min(28, Math.floor(Math.min(lineHeight, wordHeight) / 2) - 1);
    const startWord = wordNear(passage, point, reachBelow);
    const timestamp = performance.now();
    trace = {
      ...point, id: event.pointerId, passage, reachBelow, startedAt: timestamp, startWord,
      intent: event.pointerType === 'touch' ? 'pending' : 'reading',
    };
    if (trace.intent === 'reading') {
      record(passage, startWord, timestamp);
      onChange();
    }
  }

  function follow(active: Trace, point: Point) {
    const dx = point.x - active.x;
    const dy = point.y - active.y;
    if (active.intent === 'pending') {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      active.intent = Math.abs(dy) > Math.abs(dx) ? 'scrolling' : 'reading';
      if (active.intent === 'reading') record(active.passage, active.startWord, active.startedAt);
    }
    if (active.intent !== 'reading') return;
    // Sample the pointer's path without treating untouched words on other lines as read.
    const steps = Math.max(1, Math.min(96, Math.ceil(Math.hypot(dx, dy) / 6)));
    const timestamp = performance.now();
    for (let step = 1; step <= steps; step++) {
      const position = { x: active.x + dx * step / steps, y: active.y + dy * step / steps };
      record(active.passage, wordNear(active.passage, position, active.reachBelow), timestamp);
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
      record(trace.passage, trace.startWord, trace.startedAt);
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
    lastWord = undefined;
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
      record(passage, word, performance.now());
      word?.scrollIntoView({ block: 'nearest' });
      onChange();
      break;
    }
  }

  return { begin, move, end, cancel, reset, snapshot, markWords, nextWord };
}
