import type { Span } from './reading';

// Match Text Generator's worksheet model at 72651b7, including dialogue tags and French quotes.
const closingMarks = '»«"\'“”‘’)\\]';
const sentencePattern = new RegExp(
  '\\S[\\s\\S]*?(?:[.!?]+[' + closingMarks + ']*(?:\\s»(?=\\s|$))?'
  + '(?=\\s*$|\\s[\\s' + closingMarks + ']*(?![\\s' + closingMarks + '\\p{Ll}]))|$)', 'gu',
);

function hashString(text: string) {
  let hash = 0x811c9dc5;
  for (const character of text) {
    hash ^= character.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function createSequence(body: string, entryId: string) {
  const spans: Span[] = [];
  for (const paragraph of body.matchAll(/[^\n]+/g)) {
    for (const match of paragraph[0].matchAll(sentencePattern)) {
      const start = paragraph.index + match.index;
      spans.push({ start, end: start + match[0].trimEnd().length });
      if (spans.length === 6) break;
    }
    if (spans.length === 6) break;
  }
  const sentences = spans.map(({ start, end }) => body.slice(start, end));
  if (sentences.length < 3 || new Set(sentences).size < 2) return;

  const random = mulberry32(hashString(entryId));
  const indices = sentences.map((_, index) => index);
  for (let attempt = 0; attempt < 100; attempt++) {
    const order = [...indices];
    for (let end = order.length - 1; end > 0; end--) {
      const swap = Math.floor(random() * (end + 1));
      [order[end], order[swap]] = [order[swap], order[end]];
    }
    if (order.every((index, position) => index !== position)
      && order.some((index, position) => sentences[index] !== sentences[position])) return { sentences, spans, order };
  }
  return { sentences, spans, order: indices.map(index => (index + 1) % indices.length) };
}
