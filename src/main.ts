import './style.css';
import { byKey, languages, loadLibrary, passages, themes, type Language, type Passage, type Theme } from './content';
import { defaults, escape, locate, makeAnchor, paintColours, passageExcerpt, passageMarkup, readStructure, repaint, type Highlight, type PaintColour, type Preferences, type Span } from './reading';
import { emptyData, loadGuestSession, loadStore, saveGuestSession, type ReadingData } from './storage';
import { strings, type Message } from './strings';
import { icon } from './icons';
import { createSpeech, speechRates, type SpeechRate, type SpeechStatus } from './speech';
import { appendInkPoint, renderInkCanvas, type InkColour, type InkStroke, type InkSurface } from './drawing';
import pictureData from './passage-pictures.json';
import { storyPrompts } from './prompts';
import { createSequence } from './sequence';

const app = document.querySelector<HTMLDivElement>('#app')!;
const PAGE_SIZE = 12;
const LARGE_TEXT_SIZE = 32;
let data = emptyData();
let guestData: ReadingData | undefined;
let database: Awaited<ReturnType<typeof loadStore>> | undefined;
let storageError = false;
let offline: Message = 'offlinePreparing';
let preferences = { ...defaults };
let language: Language = 'en';
let theme: Theme | '' = '';
let level = '';
let search = '';
let pageLimit = PAGE_SIZE;
let favouritesOnly = false;
let favouriteSearch = '';
let filtersOpen = false;
let libraryScroll = 0;
let originCard: string | undefined;
let fromStoryPick = false;
let current: Passage | undefined;
let structure: ReturnType<typeof readStructure> | undefined;
let sentence = 0;
let completed = false;
let sequence: ReturnType<typeof createSequence>;
let sequenceResult: Message | undefined;
let timingStarted: number | undefined;
let timingTick: number | undefined;
const timedWords = new Set<number>();
let wordTrace: { pointer: number; x: number; y: number } | undefined;
let guide = false;
let toolsOpen = false;
let highlighting: 'word' | 'range' | undefined;
let startWord = 0;
let endWord = 0;
let awaitingEnd = false;
let paintOpen = false;
let drawingEnabled = false;
let drawHintTimer: number | undefined;
let paintColour: InkColour = 'sun';
let stroke: { pointer: number; canvas: HTMLCanvasElement; ink: InkStroke } | undefined;
let inkFrame = 0;
let dockTap: { pointer: number; control: HTMLButtonElement } | undefined;
let handledDockTap = false;
let undoStack: ({ marks: Highlight[] } | { strokeCount: number })[] = [];
let scrollFrame = 0;
let ignoreScrollUntil = 0;
let settingTimer: number | undefined;
let listenOpen = false;
let listenMode: 'word' | 'sentence' = 'sentence';
let listenWord = 0;
let hasPlayed = false;
let playback: SpeechStatus = 'idle';
let speakingSentence: number | undefined;
let quickListening = false;
let quickMessage: Message | undefined;
const speech = createSpeech(status => {
  playback = status;
  if (status === 'idle' || status === 'error') speakingSentence = undefined;
  if (status === 'error' && quickListening) {
    quickListening = false;
    quickMessage = 'voiceError';
  }
  refreshListening();
  refreshQuickListen();
  updateListeningTarget();
});

const activeData = () => guestData ?? data;
const isCompleted = (passage: Passage) => activeData().completed?.[passage.key] === passage.version;
const bdLetters = ['b', 'd'];
const hasBDCues = () => bdLetters.every(letter => preferences.letters.includes(letter));
const readingHistory = () => guestData ? { readingGuest: true } : null;
const interfaceLanguage = () => activeData().interfaceLanguage ?? 'en';
const defaultPassageLanguage = () => activeData().passageLanguage ?? interfaceLanguage();
const t = (message: Message) => strings[message][interfaceLanguage() === 'sl' ? 1 : 0];
const passagePlurals = { en: new Intl.PluralRules('en'), sl: new Intl.PluralRules('sl') };
const passageForms: Partial<Record<Intl.LDMLPluralRule, Message>> = {
  one: 'passageOne', two: 'passageTwo', few: 'passageFew', other: 'passageOther',
};
const heading = () => app.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
const option = (value: string, label: string, selected: string) =>
  `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`;
const button = (action: string, label: Message, classes = 'button') =>
  `<button type="button" class="${classes}" data-action="${action}">${t(label)}</button>`;
const marks = () => current ? activeData().highlights[current.key] ?? [] : [];
const favourites = () => activeData().favourites ?? [];
const inkKey = (passage: Passage) => `${passage.key}/${passage.version}`;
const inkStrokes = () => current ? activeData().ink?.[inkKey(current)] ?? [] : [];
const passagePictures: Record<string, string> = pictureData;
const thumbnail = (passage: Passage) => `${import.meta.env.BASE_URL}thumbnails/${encodeURIComponent(passagePictures[passage.key])}.webp`;
const colourLabels: Record<PaintColour, Message> = { sun: 'sun', rose: 'rose', mint: 'mintInk', sky: 'sky', lilac: 'lilac' };
const measureDock = new ResizeObserver(([entry]) => {
  app.style.setProperty('--dock-height', `${entry.target.getBoundingClientRect().height}px`);
});
const measureInk = new ResizeObserver(scheduleInkRender);

function persist() {
  if (guestData) {
    try { saveGuestSession(guestData); } catch { storageError = true; }
    return;
  }
  return database?.save(data).catch(() => {
    storageError = true;
    updateStatus();
  });
}

function setPreferences(next: Preferences) {
  preferences = next;
  activeData().preferences = next;
  persist();
  refreshPassage();
}

function saveBookmark() {
  if (completed || !current || !structure?.sentences[sentence]) return;
  const range = structure.sentences[sentence];
  const saved = activeData().bookmark;
  if (saved?.key === current.key && saved.sentence.start === range.start && saved.sentence.version === current.version) return;
  activeData().bookmark = { key: current.key, sentence: makeAnchor(current, range) };
  persist();
}

function showSentence(behavior: ScrollBehavior = 'instant') {
  ignoreScrollUntil = performance.now() + 450;
  app.querySelector(`[data-sentence="${sentence}"]`)?.scrollIntoView({ block: 'center', behavior });
}

function changeSentence(offset: number) {
  if (!structure) return;
  quickListening = false;
  speech.stop();
  sentence = Math.max(0, Math.min(structure.sentences.length - 1, sentence + offset));
  resetListeningTarget();
  saveBookmark();
  refreshPassage();
  showSentence();
}

function route() {
  if (!location.hash.startsWith('#read/')) return;
  try {
    return byKey.get(decodeURIComponent(location.hash.slice(6)));
  } catch {
    return undefined;
  }
}

function openPassage(key: string, storyPick = false) {
  if (!byKey.has(key)) return;
  if (!current) {
    libraryScroll = window.scrollY;
    originCard = key;
    fromStoryPick = storyPick;
  }
  history.pushState(readingHistory(), '', '#read/' + key);
  showRoute();
}

function closePassage() {
  history.replaceState(readingHistory(), '', location.pathname + location.search);
  showRoute();
}

function showRoute(sessionChanged = false) {
  speech.stop();
  listenOpen = false;
  cancelAnimationFrame(scrollFrame);
  scrollFrame = 0;
  const previous = current;
  if (!sessionChanged) saveBookmark();
  if (guestData && !history.state?.readingGuest) history.replaceState(readingHistory(), '');
  if (!guestData && history.state?.readingGuest) history.replaceState(null, '', location.pathname + location.search);
  current = route();
  structure = current && readStructure(current);
  completed = !!current && isCompleted(current);
  sequence = current && createSequence(current.body, current.id);
  sequenceResult = undefined;
  resetReadingTimer();
  guide = toolsOpen = awaitingEnd = false;
  highlighting = undefined;
  paintOpen = !!current && !preferences.plain;
  drawingEnabled = quickListening = false;
  window.clearTimeout(drawHintTimer);
  drawHintTimer = undefined;
  quickMessage = undefined;
  if (paintColour === 'eraser') paintColour = 'sun';
  stroke = undefined;
  undoStack = [];
  sentence = 0;
  if (current && structure) {
    const lastVisited = activeData().bookmark;
    if (lastVisited?.key === current.key) {
      const saved = locate(lastVisited.sentence, current, structure.sentences);
      sentence = Math.max(0, structure.sentences.findIndex(span => span.start === saved?.start));
    }
    saveBookmark();
  }

  render();
  heading();
  if (current) {
    window.scrollTo(0, 0);
    if (sentence > 0) showSentence();
  } else {
    window.scrollTo(0, previous ? libraryScroll : 0);
    if (previous && originCard) {
      const selector = fromStoryPick ? '.story-pick' : '[data-card]';
      const card = [...app.querySelectorAll<HTMLButtonElement>(selector)].find(item => item.dataset.key === originCard);
      const fallback = fromStoryPick ? app.querySelector<HTMLButtonElement>('.story-picks:not([hidden]) .story-pick') : null;
      (card ?? fallback ?? app.querySelector<HTMLButtonElement>('.hero button'))?.focus({ preventScroll: true });
    }
  }
}

function render() {
  measureDock.disconnect();
  measureInk.disconnect();
  stroke = undefined;
  document.documentElement.lang = interfaceLanguage();
  document.title = current ? `${current.title} · ${t('brand')}` : t('brand');
  app.dataset.view = current ? 'reader' : 'library';
  app.innerHTML = `${current ? '' : `<header class="site-header">
    <div class="header-inner">
      <button class="brand" data-action="library"><span class="brand-icon">${icon('book')}</span><span>${t('brand')}</span></button>
      <div class="header-actions">
        <span class="offline" role="status" id="offline"></span>
        ${guestData ? button('endGuest', 'endGuest') : ''}
        <button class="button settings" data-action="settings">${icon('settings')}<span>${t('settings')}</span></button>
      </div>
    </div>
  </header>`}
  <main id="main">${current ? renderReader(current) : renderLibrary()}</main>
  <dialog id="settings-dialog" aria-labelledby="settings-title"></dialog>
  <dialog id="highlights-dialog" aria-labelledby="highlights-title"></dialog>
  <dialog id="level-dialog" aria-labelledby="level-title"></dialog>
  <dialog id="voice-dialog" aria-labelledby="voice-title"></dialog>
  <dialog id="sequence-dialog" aria-labelledby="sequence-title"></dialog>
  `;
  updateStatus();
  if (current) {
    refreshControls();
    refreshPassage();
    const dock = app.querySelector('#paint-dock');
    if (dock) measureDock.observe(dock);
    app.querySelectorAll('.ink-layer').forEach(canvas => measureInk.observe(canvas));
  } else renderResults();
}

function updateStatus() {
  const label = app.querySelector('#offline');
  if (label) {
    label.textContent = t(offline);
    label.classList.toggle('is-ready', offline === 'offlineReady');
  }
}

function renderLibrary() {
  return `<div class="library-wrap">
    <section class="hero" aria-labelledby="welcome">
      <div class="hero-copy">
        <h1 id="welcome" tabindex="-1">${t('heroTitle')}</h1>
        <div class="inline-actions"><button class="button primary" data-action="open" id="start-reading">${t('start')}</button>
        <button class="button surprise" data-action="surprise">${icon('stories')} ${t('surprise')}</button></div>
        <span class="featured-title" id="featured-title" hidden></span>
      </div>
      <div class="hero-art" aria-hidden="true"></div>
    </section>
    <section class="story-picks" aria-labelledby="story-picks-title" hidden>
      <h2 id="story-picks-title">${t('storyPicks')}</h2>
      <ul id="story-picks"></ul>
    </section>
    <section aria-labelledby="browse" class="collection">
      <div class="section-title"><h2 id="browse">${t('browse')}</h2><span id="result-count" aria-live="polite"></span></div>
      <div class="library-actions">
        <button class="button filter-toggle" data-action="filters" aria-controls="library-filters" aria-expanded="${filtersOpen}">
          ${icon('settings')}<span class="sr-only" id="filter-label">${t('filters')}</span><span id="filter-summary"></span>
          <span class="filter-chevron" aria-hidden="true"></span>
        </button>
        <div class="theme-reset" hidden>${button('clearTheme', 'allThemes', 'button quiet')}</div>
        <button class="button shelf-favourites" data-action="favourites" aria-pressed="false">${icon('heart')} ${t('favourites')}</button>
      </div>
      <div class="filters" id="library-filters"${filtersOpen ? '' : ' hidden'}>
        <label class="library-filter">${t('passageLanguage')}<select id="language">${Object.entries(languages).map(([code, label]) => option(code, label, language)).join('')}</select></label>
        <div class="library-filter level-filter">
          <div class="level-filter-heading"><label for="level">${t('level')}</label>${button('level-examples', 'levelExamples', 'text-button')}</div>
          <select id="level">${option('', t('allLevels'), level)}${[1, 2, 3, 4, 5].map(item => option(String(item), `${t('level')} ${item}`, level)).join('')}</select>
        </div>
        <label>${t('search')}<span class="search-input">${icon('search')}<input type="search" id="search" value="${escape(favouritesOnly ? favouriteSearch : search)}" placeholder="${t('search')}"></span></label>
      </div>
      <ul class="picture-shelf" aria-label="${t('theme')}">
        ${themes.map(item => `<li><button class="picture-card ${item}" data-action="theme-picture" data-theme="${item}" aria-pressed="false">
          <img src="${import.meta.env.BASE_URL}pictures/${item}.webp" width="480" height="480" alt="" draggable="false">
          <span>${t(item)}</span>
        </button></li>`).join('')}
      </ul>
      <div id="results"></div><div id="more" class="more"></div>
    </section>
    ${storageError ? `<p role="status">${t('storageUnavailable')}</p>` : ''}
  </div>`;
}

function searchText(value: string, locale: Language) {
  return value.trim().toLocaleLowerCase(locale).normalize('NFD').replace(/\p{M}/gu, '');
}

function matchingPassages() {
  if (favouritesOnly) {
    return favourites().flatMap(key => {
      const passage = byKey.get(key);
      return passage && searchText(passage.title, passage.language).includes(searchText(favouriteSearch, passage.language)) ? [passage] : [];
    });
  }
  const needle = searchText(search, language);
  return passages.filter(p => p.language === language && (!theme || p.theme === theme) &&
    (!level || String(p.level) === level) && searchText(p.title, language).includes(needle));
}

function renderStoryPicks(matching: Passage[], featured?: Passage) {
  const shelf = app.querySelector<HTMLElement>('.story-picks')!;
  shelf.hidden = favouritesOnly || !featured;
  if (!featured || favouritesOnly) return;
  const picks = [featured];
  const fairyTale = !theme && matching.find(passage => passage.theme === 'fairy_tales' && !isCompleted(passage));
  const candidates = fairyTale ? [fairyTale, ...matching] : matching;
  const addPicks = (differentTheme: boolean) => {
    for (const passage of candidates) {
      if (picks.length === 3) break;
      if (picks.some(pick => pick.title === passage.title || passagePictures[pick.key] === passagePictures[passage.key]
        || (differentTheme && pick.theme === passage.theme))) continue;
      picks.push(passage);
    }
  };
  addPicks(true);
  addPicks(false);
  app.querySelector('#story-picks')!.innerHTML = picks.map(passage => `<li>
    <button class="story-pick" data-action="open" data-key="${escape(passage.key)}">
      <img src="${thumbnail(passage)}" width="144" height="144" alt="">
      <span class="story-pick-copy"><strong lang="${passage.language}">${escape(passage.title)}</strong>
        <span>${t('level')} ${passage.level}</span></span>
    </button></li>`).join('');
}

function renderResults() {
  const results = app.querySelector<HTMLDivElement>('#results');
  if (!results) return;
  const matching = matchingPassages();
  app.querySelector<HTMLElement>('.collection')!.classList.toggle('favourites-only', favouritesOnly);
  app.querySelector<HTMLElement>('.picture-shelf')!.hidden = favouritesOnly;
  controlFor('favourites')?.setAttribute('aria-pressed', String(favouritesOnly));
  controlFor('surprise')!.disabled = !matching.length;
  app.querySelectorAll<HTMLButtonElement>('[data-theme]').forEach(card => {
    card.setAttribute('aria-pressed', String(card.dataset.theme === theme));
  });
  app.querySelector<HTMLElement>('.theme-reset')!.hidden = favouritesOnly || !theme;
  const filterSummary = app.querySelector<HTMLElement>('#filter-summary')!;
  app.querySelector<HTMLElement>('#filter-label')!.textContent = favouritesOnly ? '' : t('filters');
  const activeSearch = (favouritesOnly ? favouriteSearch : search).trim();
  filterSummary.innerHTML = `${favouritesOnly ? t('searchFavourites')
    : `<span lang="${language}">${escape(languages[language])}</span> · ${level ? `${t('level')} ${level}` : t('allLevels')}`}${activeSearch ? ` · ${escape(activeSearch)}` : ''}`;
  const plural = passagePlurals[interfaceLanguage()].select(matching.length);
  app.querySelector('#result-count')!.textContent = `${matching.length} ${t(passageForms[plural] ?? 'passageOther')}`;
  results.innerHTML = matching.length
    ? `<ul class="cards">${matching.slice(0, pageLimit).map(p => `<li>
      <button class="card" data-action="open" data-card data-key="${escape(p.key)}">
        <img class="passage-thumb" src="${thumbnail(p)}" width="144" height="144" loading="lazy" alt="">
        <span class="card-content">
          <strong lang="${p.language}">${escape(p.title)}</strong>
          <span>${t('level')} ${p.level} <span aria-hidden="true">·</span> ${t('aboutMinutes').replace('{minutes}', String(p.readingMinutes))}
            ${favouritesOnly ? `<span aria-hidden="true">·</span> <span lang="${p.language}">${escape(languages[p.language])}</span>` : ''}</span>
        </span>
      </button>${favouriteButton(p)}</li>`).join('')}</ul>`
    : favouritesOnly && !favourites().length
      ? `<div class="empty"><p>${t('noFavourites')}</p></div>`
      : `<div class="empty"><p>${t('noResults')}</p>${button('clearFilters', 'clearFilters')}</div>`;
  app.querySelector('#more')!.innerHTML = matching.length > pageLimit ? button('more', 'more') : '';
  const unread = matching.filter(passage => !isCompleted(passage));
  const continuation = unread.find(passage => passage.key === activeData().bookmark?.key);
  const defaultStory = !favouritesOnly && unread.find(passage => passage.key === 'en/animal_facts_weaverbird_1');
  const featured = continuation || defaultStory || unread[0] || matching[0];
  renderStoryPicks([...unread, ...matching.filter(isCompleted)], featured);
  const start = app.querySelector<HTMLButtonElement>('#start-reading')!;
  start.disabled = !featured;
  start.dataset.key = featured?.key ?? '';
  start.textContent = t(continuation ? 'resume' : 'start');
  const title = app.querySelector<HTMLSpanElement>('#featured-title')!;
  title.hidden = !featured;
  title.lang = featured?.language ?? '';
  title.textContent = featured?.title ?? '';
}

function showLevelExamples() {
  const dialog = app.querySelector<HTMLDialogElement>('#level-dialog')!;
  const samplePassages = passages.filter(passage => passage.language === language);
  const sentences = new Intl.Segmenter(language, { granularity: 'sentence' });
  const takeExcerpt = (body: string) => [...sentences.segment(body)].slice(0, 2).map(part => part.segment).join('').trim();
  const shown = new Set<string>();
  dialog.innerHTML = `<h2 id="level-title">${t('levelExamples')}</h2>
    <p>${t('levelHelp')}</p>
    <ol class="level-examples">${[1, 2, 3, 4, 5].map(number => {
      const candidates = samplePassages.filter(passage => passage.level === number);
      const preferred = candidates.filter(passage => passage.theme === theme);
      const excerpts = [...new Set([...preferred, ...candidates])].map(passage => takeExcerpt(passage.body));
      const excerpt = excerpts.find(text => !shown.has(text)) ?? excerpts[0];
      if (!excerpt) return '';
      shown.add(excerpt);
      return `<li><strong>${t('level')} ${number}</strong><p lang="${language}">${escape(excerpt)}</p>
        <button type="button" class="button" data-action="pick-level" data-level="${number}">${t('showLevel').replace('{level}', String(number))}</button></li>`;
    }).join('')}</ol>${button('close', 'close')}`;
  dialog.showModal();
}

function favouriteButton(passage: Passage) {
  return `<button type="button" class="button favourite-button" data-action="favourite" data-key="${escape(passage.key)}"
    aria-label="${t('favourite')} · ${escape(passage.title)}" aria-pressed="${favourites().includes(passage.key)}">${icon('heart')}</button>`;
}

function toggleFavourite(control: HTMLButtonElement) {
  const key = control.dataset.key;
  if (!key || !byKey.has(key)) return;
  const previous = favourites();
  const saved = previous.includes(key);
  activeData().favourites = saved ? previous.filter(item => item !== key) : [key, ...previous];
  persist();
  if (favouritesOnly && !current) {
    const index = [...app.querySelectorAll('[data-action="favourite"]')].indexOf(control);
    renderResults();
    const remaining = app.querySelectorAll<HTMLButtonElement>('[data-action="favourite"]');
    (remaining[Math.min(index, remaining.length - 1)] ?? controlFor('favourites'))?.focus({ preventScroll: true });
  } else control.setAttribute('aria-pressed', String(!saved));
}

function renderReader(passage: Passage) {
  const prompt = storyPrompts[passage.key];
  const pictureAlt = passage.key === 'en/animal_facts_weaverbird_1' ? t('wovenNestPicture') : '';
  return `<div class="reader-wrap">
    <div class="reader-nav">
      <button class="button" data-action="library">${icon('back')} ${t('library')}</button>
      ${guestData ? `<span class="guest-status">${t('guest')}</span>` : ''}
      <div class="reader-nav-actions">${favouriteButton(passage)}
        <button class="button" id="toggle-tools" data-action="tools" aria-controls="reader-tools" aria-expanded="false">${icon('settings')} ${t('tools')}</button>
      </div>
    </div>
    <div class="reader-layout">
      <aside id="reader-tools" aria-label="${t('tools')}" hidden></aside>
      <article class="reader" id="reader">
        <div class="reader-title"><h1 tabindex="-1" lang="${passage.language}">${escape(passage.title)}</h1>
          <img class="passage-illustration" src="${thumbnail(passage)}" width="144" height="144" alt="${pictureAlt}"></div>
        <div id="guide-tools" hidden></div>
        ${renderListening(passage)}
        <section id="range-tools" aria-label="${t('chooseWords')}" hidden></section>
        <section id="timed-reading" class="timed-reading" aria-label="${t('timedReading')}" hidden>
          <dl class="reading-metrics">
            <div><dt>${t('totalWords')}</dt><dd>${structure!.words.length}</dd></div>
            <div><dt>${t('trackedWords')}</dt><dd id="tracked-words">0</dd></div>
            <div><dt>${t('readingTime')}</dt><dd id="reading-timer" role="timer">0:00</dd></div>
          </dl>
          <p id="timed-reading-hint"></p>
          <p class="sr-only" id="timed-reading-keyboard">${t('timedReadingKeyboard')}</p>
        </section>
        <div class="ink-paper">
          <p class="passage-body" id="passage" lang="${passage.language}"></p>
          <canvas class="ink-layer" data-ink-surface="text" aria-hidden="true"></canvas>
        </div>
        ${prompt ? `<details class="story-prompt"><summary>${t('tryPrompt')}</summary>
          <p lang="${passage.language}">${escape(prompt)}</p>${button('prompt-draw', 'drawIt', 'button primary')}</details>` : ''}
        <div class="reading-end" id="reading-end">${renderReadingEnd(passage)}</div>
        <div class="sketch" id="sketch">
          <p id="sketch-label" tabindex="-1">${t('drawHere')}</p>
          <div class="ink-paper sketch-paper">
            <canvas class="ink-layer" data-ink-surface="sketch" aria-hidden="true"></canvas>
          </div>
        </div>
      </article>
    </div>
    <div id="paint-dock" class="paint-dock"><div id="paint-controls"></div></div>
    <span id="paint-status" class="sr-only" role="status"></span>
  </div>`;
}

function canTrackWords() {
  return preferences.timedReading && !completed && !drawingEnabled && !highlighting && !listenOpen && !!structure?.words.length;
}

function readingElapsed() {
  return timingStarted === undefined ? 0 : performance.now() - timingStarted;
}

function formatReadingTime(elapsedMs: number) {
  const seconds = Math.floor(elapsedMs / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function resetReadingTimer() {
  window.clearInterval(timingTick);
  timingTick = timingStarted = undefined;
  wordTrace = undefined;
  timedWords.clear();
}

function refreshReadingTimer() {
  const panel = app.querySelector<HTMLElement>('#timed-reading');
  if (!panel) return;
  panel.hidden = !preferences.timedReading || completed;
  if (panel.hidden) return;
  for (const [selector, value] of [
    ['#tracked-words', String(timedWords.size)],
    ['#reading-timer', formatReadingTime(readingElapsed())],
    ['#timed-reading-hint', t(canTrackWords() ? 'timedReadingHint' : 'timedReadingReadMode')],
  ]) {
    const text = panel.querySelector(selector)!;
    if (text.textContent !== value) text.textContent = value;
  }
}

function recordReadingWord(target: Element | null) {
  const word = target?.closest<HTMLElement>('#passage [data-word]');
  if (!word) return;
  const index = Number(word.dataset.word);
  if (timingStarted === undefined) {
    if (index !== 0) return;
    timingStarted = performance.now();
    timingTick = window.setInterval(refreshReadingTimer, 250);
  }
  if (timedWords.has(index)) return;
  timedWords.add(index);
  word.classList.add('tracked-word');
}

function traceWords(event: PointerEvent) {
  if (wordTrace?.pointer !== event.pointerId) return false;
  const samples = event.getCoalescedEvents?.() ?? [];
  for (const { clientX, clientY } of [...samples, event]) {
    const dx = clientX - wordTrace.x;
    const dy = clientY - wordTrace.y;
    // Sample the path between events without guessing skipped words across a line break.
    const steps = Math.max(1, Math.min(96, Math.ceil(Math.hypot(dx, dy) / 6)));
    for (let step = 1; step <= steps; step++) {
      recordReadingWord(document.elementFromPoint(wordTrace.x + dx * step / steps, wordTrace.y + dy * step / steps));
    }
    wordTrace.x = clientX;
    wordTrace.y = clientY;
  }
  refreshReadingTimer();
  return true;
}

function renderSequenceCards() {
  if (!current || !sequence) return;
  const { order, spans } = sequence;
  const dialog = app.querySelector<HTMLDialogElement>('#sequence-dialog')!;
  const items = dialog.querySelector('#sequence-items')!;
  items.innerHTML = order.map((index, position) => {
    const excerpt = passageExcerpt(current!, spans[index]);
    const text = passageMarkup(excerpt, readStructure(excerpt), { preferences, marks: [], wordTargets: false, guide: -1 });
    const move = (offset: number, label: Message) =>
      `<button type="button" class="button sequence-arrow" data-action="sequence-move" data-index="${index}" data-offset="${offset}"
        aria-label="${t(label).replace('{position}', String(position + 1))}"${order[position + offset] === undefined ? ' disabled' : ''}>${icon('arrow')}</button>`;
    return `<li><div class="sequence-card">
      <p class="sequence-sentence" lang="${excerpt.language}">${text}</p>
      <div class="sequence-moves">${move(-1, 'sequenceUp')}${move(1, 'sequenceDown')}</div>
    </div></li>`;
  }).join('');
  dialog.querySelector('#sequence-feedback')!.textContent = sequenceResult ? t(sequenceResult) : '';
}

function openSequence() {
  if (!preferences.sentenceAssignment || !completed || !sequence) return;
  const dialog = app.querySelector<HTMLDialogElement>('#sequence-dialog')!;
  dialog.innerHTML = `<h2 id="sequence-title" tabindex="-1">${t('sequenceTitle')}</h2>
    <p class="sequence-instruction">${t('sequenceHint')}</p>
    <ol id="sequence-items" class="sequence-items"></ol>
    <p id="sequence-feedback" role="status"></p>
    <div class="inline-actions sequence-actions">${button('sequence-check', 'sequenceCheck', 'button primary')}${button('close', 'returnToPassage')}</div>`;
  dialog.dataset.font = preferences.font;
  const reader = app.querySelector<HTMLElement>('#reader')!;
  for (const name of ['--reading-size', '--line-height', '--letter-spacing', '--word-spacing']) {
    dialog.style.setProperty(name, reader.style.getPropertyValue(name));
  }
  renderSequenceCards();
  dialog.showModal();
  dialog.querySelector<HTMLElement>('h2')?.focus();
}

function moveSequenceSentence(index: number, offset: number) {
  if (!sequence || Math.abs(offset) !== 1) return;
  const position = sequence.order.indexOf(index);
  const next = position + offset;
  if (position < 0 || sequence.order[next] === undefined) return;
  [sequence.order[position], sequence.order[next]] = [sequence.order[next], sequence.order[position]];
  sequenceResult = undefined;
  renderSequenceCards();
  const selectors = `#sequence-items [data-index="${index}"]`;
  const button = app.querySelector<HTMLButtonElement>(`${selectors}[data-offset="${offset}"]:enabled`)
    ?? app.querySelector<HTMLButtonElement>(`${selectors}:enabled`);
  button?.focus({ preventScroll: true });
  button?.scrollIntoView({ block: 'nearest' });
}

function checkSequence() {
  if (!sequence) return;
  const { sentences, order } = sequence;
  sequenceResult = order.every((index, position) => sentences[index] === sentences[position]) ? 'sequenceCorrect' : 'sequenceRetry';
  app.querySelector('#sequence-feedback')!.textContent = t(sequenceResult);
}

function renderReadingEnd(passage: Passage) {
  if (!completed) return button('finish', 'finish');
  const sameLevel = passages.filter(item => item.language === passage.language && item.level === passage.level);
  const index = sameLevel.indexOf(passage);
  const following = [...sameLevel.slice(index + 1), ...sameLevel.slice(0, index)];
  const next = following.find(item => item.theme === passage.theme) ?? following[0];
  const timing = activeData().timings?.[passage.key];
  return `<h2 tabindex="-1">${t('finished')}</h2>
    ${preferences.timedReading && timing?.version === passage.version ? `<dl class="reading-metrics reading-result">
      <div><dt>${t('trackedWords')}</dt><dd>${timing.words} / ${structure!.words.length}</dd></div>
      <div><dt>${t('readingTime')}</dt><dd>${formatReadingTime(timing.elapsedMs)}</dd></div>
    </dl>` : ''}
    <div class="inline-actions reading-next-actions">
      ${preferences.sentenceAssignment && sequence ? button('sequence-open', 'sequenceTitle') : ''}
      ${next ? `<button type="button" class="button next-story" data-action="open" data-key="${escape(next.key)}">
        <img src="${thumbnail(next)}" width="144" height="144" loading="lazy" alt="">
        <span class="next-story-copy"><span>${t('readAnother')}</span><strong lang="${next.language}">${escape(next.title)}</strong></span>
        ${icon('arrow')}
      </button>` : ''}
      ${button('read-again', 'readAgain')}
    </div>`;
}

async function finishReading() {
  if (!current || completed) return;
  const passage = current;
  completed = true;
  (activeData().completed ??= {})[current.key] = current.version;
  if (activeData().bookmark?.key === current.key) {
    delete activeData().bookmark;
  }
  if (preferences.timedReading) {
    (activeData().timings ??= {})[passage.key] = { version: passage.version, words: timedWords.size, elapsedMs: readingElapsed() };
  }
  resetReadingTimer();
  const saved = persist();
  speech.stop();
  drawingEnabled = listenOpen = quickListening = false;
  highlighting = undefined;
  quickMessage = undefined;
  stroke = undefined;
  refreshControls();
  refreshPassage();
  const end = app.querySelector('#reading-end')!;
  await saved;
  if (!end.isConnected || !completed) return;
  end.innerHTML = renderReadingEnd(passage);
  end.querySelector('h2')?.focus();
}

function wordRange(first: number, last: number): Span | undefined {
  if (!structure?.words.length) return;
  const start = structure.words[Math.min(first, last)];
  const end = structure.words[Math.max(first, last)];
  if (!start || !end) return;
  return { start: start.start, end: end.end };
}

function resolvedMarks(passage: Passage, words: Span[]) {
  return marks().flatMap(mark => {
    const span = locate(mark, passage, words);
    return span ? [{ ...span, colour: mark.colour }] : [];
  });
}

function refreshPassage() {
  if (!current || !structure) return;
  const reader = app.querySelector<HTMLElement>('#reader')!;
  reader.dataset.tint = preferences.tint;
  reader.dataset.plain = String(preferences.plain);
  reader.dataset.font = preferences.font;
  reader.style.setProperty('--reading-size', `${preferences.fontSize / 16}rem`);
  reader.style.setProperty('--line-height', String(preferences.lineHeight));
  reader.style.setProperty('--letter-spacing', `${preferences.letterSpacing}em`);
  reader.style.setProperty('--word-spacing', `${preferences.wordSpacing}em`);
  const marksOnPage = resolvedMarks(current, structure.words);
  const body = app.querySelector<HTMLElement>('#passage')!;
  body.classList.toggle('is-selecting', !!highlighting);
  body.dataset.ink = paintColour;
  const tracking = canTrackWords();
  body.classList.toggle('is-tracking', tracking);
  if (tracking) {
    body.tabIndex = 0;
    body.setAttribute('aria-describedby', 'timed-reading-hint timed-reading-keyboard');
  } else {
    body.removeAttribute('tabindex');
    body.removeAttribute('aria-describedby');
    wordTrace = undefined;
  }
  body.innerHTML = passageMarkup(current, structure, {
    preferences, wordTargets: tracking || !!highlighting || (listenOpen && listenMode === 'word'), marks: marksOnPage,
    pending: highlighting === 'range' ? wordRange(startWord, endWord) : undefined, guide: guide && !preferences.plain ? sentence : -1,
  });
  if (tracking) {
    for (const word of timedWords) body.querySelector(`[data-word="${word}"]`)?.classList.add('tracked-word');
  }
  refreshReadingTimer();
  const drawing = paintOpen && drawingEnabled && !preferences.plain;
  reader.dataset.drawing = String(drawing);
  const sketch = app.querySelector<HTMLElement>('#sketch')!;
  sketch.hidden = preferences.plain || (!drawing && !inkStrokes().some(item => item.surface === 'sketch' && item.colour !== 'eraser'));
  scheduleInkRender();
  updateListeningTarget();
  const sample = app.querySelector('#cue-sample');
  if (sample) {
    const preview = passageExcerpt(current, structure.sentences[sentence]);
    sample.innerHTML = passageMarkup(preview, readStructure(preview), { preferences, marks: [], wordTargets: false, guide: -1 });
    const previewBox = sample.parentElement!;
    previewBox.dataset.font = reader.dataset.font;
    previewBox.dataset.tint = reader.dataset.tint;
    for (const name of ['--reading-size', '--line-height', '--letter-spacing', '--word-spacing']) {
      previewBox.style.setProperty(name, reader.style.getPropertyValue(name));
    }
  }
  const position = app.querySelector('#sentence-position');
  if (position) position.textContent = `${t('sentence')} ${sentence + 1} / ${structure.sentences.length}`;
  if (toolsOpen) syncQuickSupports();
}

function refreshControls() {
  if (!structure) return;
  refreshPaintControls();
  const range = app.querySelector<HTMLElement>('#range-tools')!;
  range.hidden = highlighting !== 'range';
  if (highlighting === 'range') {
    range.innerHTML = `<p>${t('selectWords')}</p>
      <div class="range-row"><div class="endpoints">${endpoint('first', 'firstWord')}${endpoint('last', 'lastWord')}</div>
      <div class="inline-actions">${button('save', 'save', 'button primary')}${button('cancel', 'cancel')}</div></div>
      <output class="sr-only" id="pending-quote" aria-live="polite" lang="${current!.language}"></output>`;
    refreshWords();
  }
  const guideTools = app.querySelector<HTMLElement>('#guide-tools')!;
  guideTools.hidden = !guide || preferences.plain;
  guideTools.innerHTML = guide ? `<div class="inline-actions">
    <button class="button" aria-label="${t('prev')}" data-action="prev">${icon('back')}</button>
    <span id="sentence-position" role="status"></span>
    <button class="button" aria-label="${t('next')}" data-action="next">${icon('arrow')}</button>
    <button class="button quiet" aria-label="${t('close')}" data-action="guide">${icon('close')}</button>
  </div>` : '';
  app.querySelector('#reader-tools [data-action="guide"]')?.setAttribute('aria-pressed', String(guide && !preferences.plain));
  refreshListening();
}

function renderListening(passage: Passage) {
  return `<section id="listen-tools" aria-labelledby="listen-title" hidden>
    <div class="tools-heading"><h2 id="listen-title" tabindex="-1">${t('listen')}</h2>
      <button class="button quiet" data-action="listen" aria-label="${t('close')}">${icon('close')}</button></div>
    <p id="listen-status" role="status"></p>
    <div id="listen-setup" hidden>${button('voice-help', 'voiceSetup')}</div>
    <div id="listen-options" hidden>
      <p>${t('tapToListen')}</p>
      <div class="listen-settings">
        <label>${t('listenTo')}<select id="listen-mode">
          ${option('sentence', t('sentence'), listenMode)}${option('word', t('word'), listenMode)}
        </select></label>
        <label>${t('speed')}<select id="listen-rate">
          ${speechRates.map((rate, index) => option(String(rate), t((['slow', 'steady', 'normal'] as const)[index]), String(preferences.speechRate))).join('')}
        </select></label>
      </div>
      <div class="stepper listen-stepper">
        <button class="button" data-action="listen-prev">←</button>
        <span id="listen-quote" lang="${passage.language}" aria-live="polite"></span>
        <button class="button" data-action="listen-next">→</button>
      </div>
      <div class="inline-actions">
        ${button('listen-play', 'play', 'button primary')}
        ${button('listen-stop', 'stop')}
      </div>
    </div>
  </section>`;
}

function canListen() {
  return listenOpen && current && !!speech.voiceFor(current.language);
}

function listenSelector() {
  return listenMode === 'word' ? `[data-word="${listenWord}"]` : `[data-sentence="${sentence}"]`;
}

function updateListeningTarget() {
  const body = app.querySelector('#passage');
  if (!body) return;
  const available = !!canListen();
  body.classList.toggle('is-listening', available);
  body.querySelector('.listen-target')?.classList.remove('listen-target');
  body.querySelector('.speaking-sentence')?.classList.remove('speaking-sentence');
  if (available && !preferences.plain) body.querySelector(listenSelector())?.classList.add('listen-target');
  if (speakingSentence !== undefined) body.querySelector(`[data-sentence="${speakingSentence}"]`)?.classList.add('speaking-sentence');
}

function resetListeningTarget() {
  const from = structure?.sentences[sentence]?.start ?? 0;
  listenWord = Math.max(0, structure?.words.findIndex(word => word.start >= from) ?? 0);
  hasPlayed = false;
  playback = 'idle';
  refreshListening();
}

function refreshListening() {
  const panel = app.querySelector<HTMLElement>('#listen-tools');
  if (!panel || !structure || !current) return;
  panel.hidden = !listenOpen;
  if (!listenOpen) return;
  const available = !!canListen();
  const status = panel.querySelector('#listen-status')!;
  const message = available ? (playback === 'error' ? t('voiceError') : '') : t('voiceUnavailable');
  if (status.textContent !== message) status.textContent = message;
  panel.querySelector<HTMLElement>('#listen-setup')!.hidden = available;
  panel.querySelector<HTMLElement>('#listen-options')!.hidden = !available;
  const wordMode = listenMode === 'word';
  const span = wordMode ? structure.words[listenWord] : structure.sentences[sentence];
  const quote = span ? current.body.slice(span.start, span.end).trim() : '';
  const text = panel.querySelector('#listen-quote')!;
  if (text.textContent !== quote) text.textContent = quote;
  const play = controlFor('listen-play')!;
  play.textContent = t(hasPlayed ? 'replay' : 'play');
  play.disabled = !quote;
  controlFor('listen-stop')!.setAttribute('aria-disabled', String(playback !== 'playing'));
  controlFor('listen-prev')!.setAttribute('aria-label', t(wordMode ? 'prevWord' : 'prev'));
  controlFor('listen-next')!.setAttribute('aria-label', t(wordMode ? 'nextWord' : 'next'));
  const index = wordMode ? listenWord : sentence;
  const count = wordMode ? structure.words.length : structure.sentences.length;
  controlFor('listen-prev')!.setAttribute('aria-disabled', String(index <= 0));
  controlFor('listen-next')!.setAttribute('aria-disabled', String(index >= count - 1));
}

function toggleListening() {
  speech.stop();
  quickListening = false;
  quickMessage = undefined;
  listenOpen = !listenOpen;
  if (listenOpen) {
    highlighting = undefined;
    drawingEnabled = false;
    stroke = undefined;
    resetListeningTarget();
  }
  refreshControls();
  refreshPassage();
  controlFor('listen')?.focus({ preventScroll: true });
}

function selectListeningTarget(index: number) {
  if (!structure) return;
  speech.stop();
  if (listenMode === 'word') {
    const word = structure.words[index];
    if (!word) return;
    listenWord = index;
    const containing = structure.sentences.findIndex(span => span.start <= word.start && word.start < span.end);
    if (containing >= 0) sentence = containing;
  } else {
    if (!structure.sentences[index]) return;
    sentence = index;
  }
  hasPlayed = false;
  playback = 'idle';
  saveBookmark();
  refreshPassage();
  refreshListening();
}

function playSelection() {
  if (!canListen() || !current || !structure) return;
  const span = listenMode === 'word' ? structure.words[listenWord] : structure.sentences[sentence];
  if (!span) return;
  hasPlayed = true;
  speakSpan(span, listenMode === 'sentence' ? sentence : undefined);
}

function speakSpan(span: Span, sentenceIndex?: number) {
  if (!current) return;
  speech.stop();
  speakingSentence = sentenceIndex;
  speech.play(current.body.slice(span.start, span.end).trim(), current.language, preferences.speechRate);
}

function playNextSentence() {
  if (!current || !structure || !quickListening) return;
  const span = structure.sentences[sentence];
  speakingSentence = sentence;
  saveBookmark();
  const started = speech.play(current.body.slice(span.start, span.end), current.language, preferences.speechRate, () => {
    if (quickListening && structure && sentence + 1 < structure.sentences.length) {
      sentence += 1;
      playNextSentence();
    } else {
      quickListening = false;
      refreshQuickListen();
    }
  });
  if (!started) {
    quickListening = false;
    speakingSentence = undefined;
    refreshQuickListen();
    updateListeningTarget();
    return;
  }
  const line = app.querySelector('.speaking-sentence')?.getBoundingClientRect();
  const toolbar = app.querySelector('#paint-dock')?.getBoundingClientRect().top ?? innerHeight;
  if (line && (line.top < 12 || line.bottom > toolbar - 12)) showSentence();
  const position = app.querySelector('#sentence-position');
  if (position) {
    app.querySelector('.guided')?.classList.remove('guided');
    app.querySelector('.speaking-sentence')?.classList.add('guided');
    position.textContent = `${t('sentence')} ${sentence + 1} / ${structure.sentences.length}`;
  }
}

function refreshQuickListen() {
  const control = controlFor('quick-listen');
  if (!control || !current) return;
  const name = quickListening && playback === 'playing' ? 'pause'
    : quickListening && playback === 'paused' ? 'resumeListen' : 'listen';
  const unavailable = !quickListening && !speech.voiceFor(current.language);
  const label = control.querySelector('.quick-listen-label')!;
  if (label.textContent !== t(name)) label.textContent = t(name);
  control.querySelector<HTMLElement>('.voice-badge')!.hidden = !unavailable;
  if (unavailable) control.setAttribute('aria-label', `${t(name)} · ${t('noVoice')}`);
  else control.removeAttribute('aria-label');
  const status = app.querySelector('#quick-listen-status')!;
  const message = quickMessage ? t(quickMessage) : '';
  if (status.textContent !== message) status.textContent = message;
}

function quickListen() {
  if (!current || !structure?.sentences.length) return;
  quickMessage = undefined;
  if (quickListening && playback === 'playing') {
    speech.pause();
    return;
  }
  if (quickListening && playback === 'paused') {
    speech.resume();
    return;
  }
  if (!speech.voiceFor(current.language)) {
    showVoiceHelp();
    return;
  }
  speech.stop();
  drawingEnabled = listenOpen = false;
  highlighting = undefined;
  stroke = undefined;
  quickListening = true;
  refreshControls();
  refreshPassage();
  playNextSentence();
}

function showVoiceHelp() {
  if (!current) return;
  const dialog = app.querySelector<HTMLDialogElement>('#voice-dialog')!;
  const platforms: [string, Message][] = [
    [t('voiceAppleMobile'), 'voiceAppleMobileSteps'], ['Android', 'voiceAndroidSteps'],
    ['Mac', 'voiceMacSteps'], ['Windows', 'voiceWindowsSteps'], ['Chromebook', 'voiceChromeSteps'],
  ];
  dialog.innerHTML = `<h2 id="voice-title">${t('voiceSetup')}</h2>
    <p>${t('voiceSetupIntro')} <strong lang="${current.language}">${escape(languages[current.language])}</strong></p>
    <div class="voice-platforms">${platforms.map(([label, steps]) => `<details><summary>${label}</summary><p>${t(steps)}</p></details>`).join('')}</div>
    <p>${t('voiceSetupAfter')}</p>${button('close', 'close', 'button primary')}`;
  dialog.showModal();
}

function renderPaintControls() {
  const quick = `<button class="button quick-listen" data-action="quick-listen">${icon('listen')}
    <span class="quick-listen-copy"><span class="quick-listen-label">${t('listen')}</span><small class="voice-badge" hidden>${t('noVoice')}</small></span></button>`;
  const status = '<p id="quick-listen-status" class="quick-listen-status" role="status"></p>';
  if (!paintOpen) {
    return `<div class="paint-mode-bar"><button class="button paint-launch" data-action="paint" aria-expanded="false" aria-controls="paint-controls">
      <span class="paint-emblem">${icon('highlight')}</span>${t('paint')}
    </button>${quick}</div>${status}`;
  }
  return `<div class="paint-tray" role="group" aria-label="${t('paint')}" aria-describedby="paint-hint">
    <div class="paint-mode-bar"><div class="paint-mode-switch">
      <button class="button" data-action="mode-read" aria-pressed="true">${t('readMode')}</button>
      <button class="button" data-action="mode-draw" aria-pressed="false">${t('drawMode')}</button>
      <button class="button" data-action="mode-highlight" aria-pressed="false">${t('highlight')}</button>
    </div>${quick}</div>
    <div class="paint-swatches">
      ${paintColours.map(colour => `<button class="swatch ink-${colour}" data-action="colour" data-colour="${colour}"
        aria-label="${t(colourLabels[colour])}" title="${t(colourLabels[colour])}" aria-pressed="false">
        <span>${icon('check')}</span></button>`).join('')}
      <button class="button quiet paint-eraser" data-action="colour" data-colour="eraser" aria-label="${t('eraser')}" title="${t('eraser')}" aria-pressed="false" hidden>${icon('eraser')}</button>
    </div>
    <button class="button quiet paint-undo" data-action="undo-paint" aria-label="${t('undo')}" title="${t('undo')}" hidden>${icon('undo')}</button>
  </div>
  <div class="paint-tap-hint sr-only"><span id="paint-hint"></span>
    <button type="button" class="text-button" data-action="highlight" aria-controls="range-tools" hidden>${t('chooseWords')}</button>
    <button type="button" class="text-button" data-action="range-controls" aria-controls="range-tools" hidden>${t('selectionControls')}</button></div>${status}`;
}

function refreshPaintControls() {
  const dock = app.querySelector<HTMLElement>('#paint-dock')!;
  const controls = dock.querySelector<HTMLElement>('#paint-controls')!;
  if (dock.dataset.open !== String(paintOpen) || !controls.firstChild) {
    dock.dataset.open = String(paintOpen);
    controls.innerHTML = renderPaintControls();
  }
  refreshQuickListen();
  if (!paintOpen) return;
  const editing = drawingEnabled || !!highlighting;
  dock.dataset.editing = String(editing);
  controls.querySelector<HTMLButtonElement>('.paint-eraser')!.hidden = !editing;
  controls.querySelector<HTMLButtonElement>('.paint-undo')!.hidden = !editing;
  controlFor('mode-read')?.setAttribute('aria-pressed', String(!editing));
  controlFor('mode-draw')?.setAttribute('aria-pressed', String(drawingEnabled));
  controlFor('mode-highlight')?.setAttribute('aria-pressed', String(!!highlighting));
  controls.querySelectorAll<HTMLButtonElement>('[data-colour]').forEach(swatch => {
    swatch.setAttribute('aria-pressed', String(editing && swatch.dataset.colour === paintColour));
  });
  const hint = controls.querySelector('#paint-hint')!;
  const drawingHint = drawingEnabled && drawHintTimer !== undefined;
  hint.parentElement!.classList.toggle('sr-only', !highlighting && !drawingHint);
  hint.classList.toggle('sr-only', highlighting === 'range');
  controls.querySelector<HTMLButtonElement>('[data-action="highlight"]')!.hidden = highlighting !== 'word';
  controls.querySelector<HTMLButtonElement>('[data-action="range-controls"]')!.hidden = highlighting !== 'range';
  const erasing = paintColour === 'eraser';
  hint.textContent = t(highlighting ? (erasing ? 'eraseWordHint' : 'highlightHint') : drawingEnabled ? (erasing ? 'eraseHint' : 'paintHint') : 'readHint');
  controlFor('undo-paint')?.setAttribute('aria-disabled', String(!undoStack.length));
}

function togglePaint() {
  paintOpen = !paintOpen;
  drawingEnabled = false;
  highlighting = undefined;
  stroke = undefined;
  if (paintOpen) {
    quickListening = false;
    speech.stop();
    listenOpen = false;
    if (preferences.plain) setPreferences({ ...preferences, plain: false });
  }
  refreshControls();
  refreshPassage();
  (paintOpen
    ? controlFor('mode-read')
    : controlFor('paint'))?.focus({ preventScroll: true });
}

function changeDrawingMode(enabled: boolean) {
  if (enabled && !drawingEnabled) {
    window.clearTimeout(drawHintTimer);
    drawHintTimer = window.setTimeout(() => {
      drawHintTimer = undefined;
      if (current) refreshPaintControls();
    }, 4200);
  }
  drawingEnabled = enabled;
  highlighting = undefined;
  stroke = undefined;
  if (enabled) {
    speech.stop();
    quickListening = listenOpen = false;
    quickMessage = undefined;
    paintOpen = true;
    if (preferences.plain) setPreferences({ ...preferences, plain: false });
  }
  refreshControls();
  refreshPassage();
}

function scheduleInkRender() {
  if (inkFrame) return;
  inkFrame = requestAnimationFrame(() => {
    inkFrame = 0;
    const saved = inkStrokes();
    app.querySelectorAll<HTMLCanvasElement>('.ink-layer').forEach(canvas => renderInkCanvas(canvas, saved, stroke?.ink));
  });
}

function addUndo(undo: (typeof undoStack)[number]) {
  undoStack.push(undo);
  if (undoStack.length > 30) undoStack.shift();
}

function saveInk(next: InkStroke[]) {
  if (!current) return;
  (activeData().ink ??= {})[inkKey(current)] = next;
  persist();
  scheduleInkRender();
  refreshPaintControls();
}

function saveMarks(next: Highlight[]) {
  if (!current) return;
  activeData().highlights[current.key] = next;
  persist();
  refreshPassage();
  refreshPaintControls();
}

function changeMarks(next: Highlight[]) {
  const previous = marks();
  if (previous === next) return;
  addUndo({ marks: previous });
  saveMarks(next);
}

function paintRange(range: Span) {
  if (!current || !structure) return;
  const colour = paintColour === 'eraser' ? undefined : paintColour;
  changeMarks(repaint(current, structure.words, marks(), range, colour));
  const announcement = app.querySelector('#paint-status');
  if (announcement) announcement.textContent = `${t(colour ? 'coloured' : 'erased')}: ${current.body.slice(range.start, range.end)}`;
}

function chooseColour(colour: InkColour) {
  paintColour = colour;
  if (highlighting) {
    refreshPaintControls();
    refreshPassage();
  } else changeDrawingMode(true);
}

function endpoint(name: string, label: Message) {
  return `<fieldset><legend>${t(label)}</legend><div class="stepper">
    <button class="button" data-action="${name}-1" aria-label="${t(label)} · ${t('earlier')}">−</button>
    <span id="${name}-word" lang="${current!.language}"></span>
    <button class="button" data-action="${name}+1" aria-label="${t(label)} · ${t('later')}">+</button>
  </div></fieldset>`;
}

function refreshWords() {
  if (!structure || !current || highlighting !== 'range') return;
  function wordAt(index: number) {
    const word = structure!.words[index];
    return word ? current!.body.slice(word.start, word.end) : '';
  }
  app.querySelector('#first-word')!.textContent = wordAt(Math.min(startWord, endWord));
  app.querySelector('#last-word')!.textContent = wordAt(Math.max(startWord, endWord));
  const span = wordRange(startWord, endWord);
  app.querySelector('#pending-quote')!.textContent = span ? current.body.slice(span.start, span.end) : '';
}

function changeEndpoint(first: boolean, delta: number) {
  if (!structure) return;
  const low = Math.min(startWord, endWord);
  const high = Math.max(startWord, endWord);
  startWord = first ? Math.max(0, Math.min(high, low + delta)) : low;
  endWord = first ? high : Math.max(low, Math.min(structure.words.length - 1, high + delta));
  awaitingEnd = false;
  refreshWords();
  refreshPassage();
  app.querySelector(`[data-word="${first ? startWord : endWord}"]`)?.scrollIntoView({ block: 'nearest' });
}

function setHighlight(mode?: 'word' | 'range') {
  highlighting = structure?.words.length ? mode : undefined;
  awaitingEnd = false;
  if (highlighting) {
    paintOpen = true;
    if (drawingEnabled && paintColour === 'eraser') paintColour = 'sun';
    speech.stop();
    quickListening = false;
    quickMessage = undefined;
    drawingEnabled = false;
    stroke = undefined;
    listenOpen = false;
    const from = structure!.sentences[sentence]?.start ?? 0;
    startWord = endWord = Math.max(0, structure!.words.findIndex(word => word.start >= from));
    if (preferences.plain) setPreferences({ ...preferences, plain: false });
    if (toolsOpen) {
      toolsOpen = false;
      renderTools();
    }
  }
  refreshControls();
  refreshPassage();
  if (highlighting === 'range') focusRangeControls();
  else controlFor('mode-highlight')?.focus({ preventScroll: true });
}

function focusRangeControls() {
  controlFor('first-1')?.focus({ preventScroll: true });
  const range = app.querySelector('#range-tools')!;
  const toolbarTop = app.querySelector('#paint-dock')!.getBoundingClientRect().top;
  const roomForText = Math.min(110, innerHeight / 4);
  const block = range.getBoundingClientRect().bottom + roomForText > toolbarTop ? 'start' : 'nearest';
  range.scrollIntoView({ block });
}

function showHighlights() {
  if (!current) return;
  const dialog = app.querySelector<HTMLDialogElement>('#highlights-dialog')!;
  const saved = marks();
  dialog.innerHTML = `<h2 id="highlights-title">${t('highlights')}</h2>
    ${saved.length ? `<ul class="highlights-list">${saved.map(mark => {
      const match = locate(mark, current!, structure!.words);
      const colour = mark.colour && paintColours.includes(mark.colour) ? mark.colour : 'sun';
      return `<li><div><q class="marked ink-${colour}" lang="${current!.language}">${escape(mark.quote)}</q>${match ? '' : `<small>${t('unmatched')}</small>`}</div>
      <div class="inline-actions">${match ? `<button class="button" data-action="find-mark" data-id="${escape(mark.id)}">${t('guide')}</button>` : ''}
      <button class="button" data-action="remove" data-id="${escape(mark.id)}">${t('remove')}</button></div></li>`;
    }).join('')}</ul>` : `<p>${t('noHighlights')}</p>`}
    <div class="inline-actions">${undoStack.length ? button('undo', 'undo') : ''}${button('close', 'close', 'button primary')}</div>`;
  if (!dialog.open) dialog.showModal();
}

function checkbox(name: keyof Preferences, label: Message, checked: boolean) {
  return `<label class="check"><input type="checkbox" data-preference="${name}" ${checked ? 'checked' : ''}>${t(label)}</label>`;
}

function slider(name: 'fontSize' | 'lineHeight' | 'letterSpacing' | 'wordSpacing', label: Message, min: number, max: number, step: number, unit = '') {
  return `<label class="slider"><span><span id="${name}-label">${t(label)}</span><span class="slider-value" id="${name}-value" aria-hidden="true">${preferences[name]}${unit}</span></span>
    <input data-preference="${name}" data-unit="${unit}" type="range" min="${min}" max="${max}" step="${step}" value="${preferences[name]}"
      aria-labelledby="${name}-label" aria-valuetext="${preferences[name]}${unit}"></label>`;
}

function syncQuickSupports() {
  const panel = app.querySelector<HTMLElement>('#reader-tools')!;
  const pressed = {
    'larger-text': preferences.fontSize >= LARGE_TEXT_SIZE,
    'quick-syllables': !preferences.plain && preferences.syllables,
    'quick-bd': !preferences.plain && hasBDCues(),
    plain: preferences.plain,
  };
  for (const [action, enabled] of Object.entries(pressed)) {
    panel.querySelector(`[data-action="${action}"]`)?.setAttribute('aria-pressed', String(enabled));
  }
  const fontSize = panel.querySelector<HTMLInputElement>('[data-preference="fontSize"]');
  if (fontSize && fontSize.valueAsNumber !== preferences.fontSize) {
    const formattedSize = `${preferences.fontSize} px`;
    fontSize.value = String(preferences.fontSize);
    fontSize.setAttribute('aria-valuetext', formattedSize);
    panel.querySelector('#fontSize-value')!.textContent = formattedSize;
  }
  const syllables = panel.querySelector<HTMLInputElement>('[data-preference="syllables"]');
  if (syllables) syllables.checked = preferences.syllables;
  for (const letter of bdLetters) {
    const cue = panel.querySelector<HTMLInputElement>(`[data-letter="${letter}"]`);
    if (cue) cue.checked = preferences.letters.includes(letter);
  }
}

function renderTools() {
  const panel = app.querySelector<HTMLElement>('#reader-tools')!;
  panel.hidden = !toolsOpen;
  app.querySelector('#toggle-tools')!.setAttribute('aria-expanded', String(toolsOpen));
  if (!toolsOpen) return;
  panel.innerHTML = `<div class="tools-heading"><h2>${t('tools')}</h2>
    <button class="button quiet" data-action="tools" aria-label="${t('close')}">${icon('close')}</button></div>
    <div class="quick-supports" role="group" aria-label="${t('quickSupports')}">
      ${button('larger-text', 'largerText')}${button('quick-syllables', 'syllableColours')}${button('quick-bd', 'bdHelp')}
    </div>
    <div class="panel-actions">
      <button class="button" data-action="listen" aria-controls="listen-tools" aria-expanded="${listenOpen}">${icon('listen')} ${t('listen')}</button>
      <button class="button" data-action="guide" aria-pressed="${guide && !preferences.plain}">${icon('guide')} ${t('guide')}</button>
      <button class="button" data-action="highlight" aria-controls="range-tools" aria-expanded="${highlighting === 'range'}">${t('chooseWords')}</button>
      ${button('highlights', 'highlights')}
    </div>
    <div class="tool-preview"><p id="cue-sample" lang="${current!.language}"></p></div>
    <fieldset><legend>${t('syllables')}</legend>
      ${checkbox('syllables', 'syllableColours', preferences.syllables)}
      ${checkbox('ticks', 'syllableTicks', preferences.ticks)}
      ${current!.review.syllablesReviewed ? '' : `<small>${t('syllableReview')}</small>`}
    </fieldset>
    <fieldset><legend>${t('letters')}</legend><div class="letter-list">
      ${['b', 'd', 'p', 'q'].map(letter => `<label class="letter-option cue-${letter}"><input type="checkbox" data-letter="${letter}" ${preferences.letters.includes(letter) ? 'checked' : ''}> ${letter}</label>`).join('')}
    </div>
      <label class="extra-letter">${t('extra')} <input id="extra-letter" value="${escape(preferences.extra)}" size="3"></label>
      ${checkbox('uppercase', 'uppercase', preferences.uppercase)}
      ${checkbox('underline', 'underline', preferences.underline)}
    </fieldset>
    <fieldset><legend>${t('page')}</legend>
      <label>${t('font')}<select data-preference="font">${['Andika','Lexend','System'].map(font => option(font, font, preferences.font)).join('')}</select></label>
      ${slider('fontSize','fontSize',18,52,2,' px')}
      ${slider('lineHeight','lineHeight',1.3,2.4,.1)}
      ${slider('letterSpacing','letterSpacing',0,.16,.01,' em')}
      ${slider('wordSpacing','wordSpacing',0,.4,.05,' em')}
      <label>${t('tint')}<select data-preference="tint">${(['paper','cream','mint'] as const).map(tint => option(tint,t(tint),preferences.tint)).join('')}</select></label>
    </fieldset>
    <div class="panel-actions"><button class="button" data-action="plain" aria-pressed="${preferences.plain}">${t('plain')}</button>
      ${button('settings', 'settings')}${guestData ? button('endGuest', 'endGuest') : ''}</div>`;
  refreshPassage();
}

function showSettings() {
  const dialog = app.querySelector<HTMLDialogElement>('#settings-dialog')!;
  dialog.innerHTML = `<h2 id="settings-title">${t('settings')}</h2>
    <label>${t('interfaceLanguage')}<select id="interface-language" aria-describedby="language-help">
      ${option('en', 'English', interfaceLanguage())}
      ${option('sl', 'Slovenščina', interfaceLanguage())}
    </select></label>
    <p id="language-help">${t('languageHelp')}</p>
    <fieldset><legend>${t('teacherOptions')}</legend>
      ${checkbox('timedReading', 'timedReading', preferences.timedReading)}
      ${checkbox('sentenceAssignment', 'sentenceAssignment', preferences.sentenceAssignment)}
    </fieldset>
    <div class="settings-actions">${guestData ? button('endGuest', 'endGuest') : button('guest', 'guest')}
      ${guestData ? '' : button('clearData', 'clearData')}</div>
    <p>${t(offline)}</p>
    ${storageError ? `<p role="status">${t('storageUnavailable')}</p>` : ''}
    ${button('close', 'close', 'button primary')}`;
  dialog.showModal();
}

function resetFilters() {
  theme = level = search = '';
  pageLimit = PAGE_SIZE;
}

app.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0) return;
  handledDockTap = false;
  const target = event.target as Element;
  if (canTrackWords() && target.closest('#passage')) {
    wordTrace = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
    app.setPointerCapture(event.pointerId);
    recordReadingWord(target);
    refreshReadingTimer();
    return;
  }
  if (!paintOpen) return;
  const control = target.closest<HTMLButtonElement>('#paint-controls button');
  if (control && event.pointerType === 'touch') {
    dockTap = { pointer: event.pointerId, control };
    return;
  }
  if (!drawingEnabled || preferences.plain || stroke || !(target instanceof HTMLCanvasElement)) return;
  const surface = target.dataset.inkSurface as InkSurface;
  if (!surface) return;
  const ink: InkStroke = { surface, colour: paintColour, points: [] };
  stroke = { pointer: event.pointerId, canvas: target, ink };
  appendInkPoint(ink, event, target.getBoundingClientRect());
  event.preventDefault();
  app.setPointerCapture(event.pointerId);
  scheduleInkRender();
});

app.addEventListener('pointermove', event => {
  if (traceWords(event)) return;
  if (stroke?.pointer !== event.pointerId) return;
  const bounds = stroke.canvas.getBoundingClientRect();
  for (const sample of event.getCoalescedEvents?.() ?? []) appendInkPoint(stroke.ink, sample, bounds);
  appendInkPoint(stroke.ink, event, bounds);
  scheduleInkRender();
});

app.addEventListener('pointerup', event => {
  if (traceWords(event)) {
    wordTrace = undefined;
    return;
  }
  if (dockTap?.pointer === event.pointerId) {
    const { control } = dockTap;
    dockTap = undefined;
    if (control.contains(document.elementFromPoint(event.clientX, event.clientY))) {
      // A browser can suppress the first synthesized click after a drag.
      handledDockTap = true;
      control.click();
    }
    return;
  }
  if (stroke?.pointer !== event.pointerId) return;
  const { ink, canvas } = stroke;
  stroke = undefined;
  appendInkPoint(ink, event, canvas.getBoundingClientRect());
  const saved = inkStrokes();
  if (ink.colour !== 'eraser' || saved.some(item => item.surface === ink.surface)) {
    addUndo({ strokeCount: saved.length });
    saveInk([...saved, ink]);
  } else scheduleInkRender();
});

function cancelStroke(event: PointerEvent) {
  if (wordTrace?.pointer === event.pointerId) wordTrace = undefined;
  if (dockTap?.pointer === event.pointerId) dockTap = undefined;
  if (stroke?.pointer !== event.pointerId) return;
  stroke = undefined;
  scheduleInkRender();
}
app.addEventListener('pointercancel', cancelStroke);
app.addEventListener('lostpointercapture', cancelStroke);

app.addEventListener('keydown', event => {
  const passage = event.target as HTMLElement;
  if (event.key !== 'ArrowRight' || passage.id !== 'passage' || !canTrackWords()) return;
  event.preventDefault();
  const next = structure!.words.findIndex((_, index) => !timedWords.has(index));
  if (next < 0) return;
  const word = passage.querySelector(`[data-word="${next}"]`);
  recordReadingWord(word);
  word?.scrollIntoView({ block: 'nearest' });
  refreshReadingTimer();
});

function newSession(guest: boolean) {
  if (guest) {
    saveBookmark();
    persist();
  }
  guestData = guest ? { ...emptyData(), interfaceLanguage: data.interfaceLanguage } : undefined;
  try { saveGuestSession(guestData); } catch { storageError = true; }
  preferences = { ...defaults, ...activeData().preferences };
  language = defaultPassageLanguage();
  resetFilters();
  favouritesOnly = false;
  favouriteSearch = '';
  filtersOpen = false;
  libraryScroll = 0;
  originCard = undefined;
  history.replaceState(readingHistory(), '', location.pathname + location.search);
  showRoute(true);
}

app.addEventListener('click', event => {
  const target = event.target as Element;
  const control = target.closest<HTMLButtonElement>('[data-action]');
  if (handledDockTap && event.isTrusted && event.detail) {
    // The tray can resize on pointerup, sending the compatibility click to
    // a different control. The tap was already handled at its original target.
    handledDockTap = false;
    return;
  }
  if (!control) {
    const word = target.closest<HTMLElement>('[data-word]');
    if (highlighting && word) {
      const index = Number(word.dataset.word);
      if (highlighting === 'word') {
        const range = structure?.words[index];
        if (range) paintRange(range);
      } else {
        if (awaitingEnd) endWord = index;
        else startWord = endWord = index;
        awaitingEnd = !awaitingEnd;
        refreshWords();
        refreshPassage();
      }
    } else if (canListen() && target.closest('#passage') && window.getSelection()?.isCollapsed !== false) {
      const node = listenMode === 'word' ? word : target.closest<HTMLElement>('[data-sentence]');
      if (node) {
        selectListeningTarget(Number(node.dataset[listenMode]));
        playSelection();
      }
    }
    return;
  }
  const action = control.dataset.action;
  if (control.getAttribute('aria-disabled') === 'true') return;
  switch (action) {
    case 'library': if (current) closePassage(); else window.scrollTo(0, 0); break;
    case 'open': if (control.dataset.key) openPassage(control.dataset.key, control.classList.contains('story-pick')); break;
    case 'favourite': toggleFavourite(control); break;
    case 'favourites':
      favouritesOnly = !favouritesOnly;
      pageLimit = PAGE_SIZE;
      app.querySelector<HTMLInputElement>('#search')!.value = favouritesOnly ? favouriteSearch : search;
      renderResults();
      break;
    case 'surprise': {
      const choices = matchingPassages();
      const pick = choices[Math.floor(Math.random() * choices.length)];
      if (pick) openPassage(pick.key);
      break;
    }
    case 'theme-picture': {
      const picked = themes.find(item => item === control.dataset.theme);
      if (!picked) break;
      theme = theme === picked ? '' : picked;
      pageLimit = PAGE_SIZE;
      renderResults();
      break;
    }
    case 'clearTheme': {
      const previous = theme;
      theme = '';
      pageLimit = PAGE_SIZE;
      renderResults();
      app.querySelector<HTMLButtonElement>(`[data-theme="${previous}"]`)?.focus();
      break;
    }
    case 'filters':
      filtersOpen = !filtersOpen;
      control.setAttribute('aria-expanded', String(filtersOpen));
      app.querySelector<HTMLElement>('#library-filters')!.hidden = !filtersOpen;
      break;
    case 'finish': void finishReading(); break;
    case 'sequence-open': openSequence(); break;
    case 'sequence-move': moveSequenceSentence(Number(control.dataset.index), Number(control.dataset.offset)); break;
    case 'sequence-check': checkSequence(); break;
    case 'read-again': {
      const read = activeData().completed;
      if (current && read) {
        delete read[current.key];
        const timings = activeData().timings;
        if (timings) delete timings[current.key];
        showRoute();
      }
      break;
    }
    case 'tools':
      toolsOpen = !toolsOpen;
      renderTools();
      if (toolsOpen) app.querySelector<HTMLButtonElement>('#reader-tools button')?.focus({ preventScroll: true });
      else app.querySelector<HTMLButtonElement>('#toggle-tools')?.focus({ preventScroll: true });
      break;
    case 'paint': togglePaint(); break;
    case 'mode-read': changeDrawingMode(false); break;
    case 'mode-draw': changeDrawingMode(true); break;
    case 'mode-highlight': setHighlight(highlighting ? undefined : 'word'); break;
    case 'quick-listen': quickListen(); break;
    case 'voice-help': showVoiceHelp(); break;
    case 'prompt-draw': {
      changeDrawingMode(true);
      const label = app.querySelector<HTMLElement>('#sketch-label');
      label?.focus({ preventScroll: true });
      label?.scrollIntoView({ block: 'start' });
      break;
    }
    case 'colour': chooseColour(control.dataset.colour as InkColour); break;
    case 'highlight': setHighlight('range'); break;
    case 'range-controls': focusRangeControls(); break;
    case 'cancel': setHighlight(); break;
    case 'listen':
      toggleListening();
      toolsOpen = false;
      renderTools();
      if (listenOpen) app.querySelector<HTMLElement>('#listen-title')?.focus();
      else app.querySelector<HTMLButtonElement>('#toggle-tools')?.focus({ preventScroll: true });
      break;
    case 'listen-play': playSelection(); break;
    case 'listen-stop': speech.stop(); break;
    case 'listen-prev': case 'listen-next':
      selectListeningTarget((listenMode === 'word' ? listenWord : sentence) + (action === 'listen-prev' ? -1 : 1));
      app.querySelector(listenSelector())?.scrollIntoView({ block: 'nearest' });
      break;
    case 'guide':
      guide = preferences.plain || !guide;
      if (preferences.plain) setPreferences({ ...preferences, plain: false });
      refreshControls();
      refreshPassage();
      toolsOpen = false;
      renderTools();
      (guide ? controlFor('next') : app.querySelector<HTMLButtonElement>('#toggle-tools'))?.focus({ preventScroll: true });
      break;
    case 'prev': changeSentence(-1); break;
    case 'next': changeSentence(1); break;
    case 'first-1': case 'first+1': case 'last-1': case 'last+1':
      changeEndpoint(action.startsWith('first'), action.endsWith('+1') ? 1 : -1);
      break;
    case 'save': {
      const span = wordRange(startWord, endWord);
      if (!current || !span) break;
      paintRange(span);
      setHighlight();
      break;
    }
    case 'highlights': showHighlights(); break;
    case 'find-mark': {
      const item = marks().find(mark => mark.id === control.dataset.id);
      if (!item || !current || !structure) break;
      const match = locate(item, current, structure.words);
      if (!match) break;
      const index = structure.sentences.findIndex(span => span.start <= match.start && match.start < span.end);
      control.closest('dialog')?.close();
      changeSentence(index - sentence);
      break;
    }
    case 'remove': {
      const list = marks();
      const index = list.findIndex(mark => mark.id === control.dataset.id);
      if (index < 0) break;
      changeMarks(list.filter((_, position) => position !== index));
      showHighlights();
      app.querySelector<HTMLButtonElement>('#highlights-dialog [data-action="undo"]')?.focus();
      break;
    }
    case 'undo-paint':
    case 'undo': {
      const before = undoStack.pop();
      if (!before) break;
      if ('marks' in before) saveMarks(before.marks);
      else saveInk(inkStrokes().slice(0, before.strokeCount));
      const dialog = app.querySelector<HTMLDialogElement>('#highlights-dialog');
      if (dialog?.open) {
        showHighlights();
        dialog.querySelector<HTMLButtonElement>('[data-action="close"]')?.focus();
      }
      break;
    }
    case 'larger-text':
      setPreferences(preferences.fontSize >= LARGE_TEXT_SIZE
        ? { ...preferences, fontSize: preferences.fontSizeBeforeLarger ?? defaults.fontSize, fontSizeBeforeLarger: undefined }
        : { ...preferences, fontSize: LARGE_TEXT_SIZE, fontSizeBeforeLarger: preferences.fontSize });
      break;
    case 'quick-syllables':
      setPreferences({ ...preferences, syllables: preferences.plain || !preferences.syllables, plain: false });
      break;
    case 'quick-bd': {
      const letters = !preferences.plain && hasBDCues() ? preferences.letters.filter(letter => !bdLetters.includes(letter))
        : [...new Set([...preferences.letters, ...bdLetters])];
      setPreferences({ ...preferences, letters, plain: false });
      break;
    }
    case 'plain':
      if (!preferences.plain) {
        paintOpen = drawingEnabled = false;
        highlighting = undefined;
        stroke = undefined;
      }
      setPreferences({ ...preferences, plain: !preferences.plain });
      control.setAttribute('aria-pressed', String(preferences.plain));
      refreshControls();
      refreshPassage();
      break;
    case 'settings': showSettings(); break;
    case 'level-examples': showLevelExamples(); break;
    case 'pick-level': {
      const select = app.querySelector<HTMLSelectElement>('#level')!;
      select.value = level = control.dataset.level!;
      pageLimit = PAGE_SIZE;
      renderResults();
      control.closest('dialog')?.close();
      select.focus({ preventScroll: true });
      break;
    }
    case 'close':
      control.closest('dialog')?.close();
      break;
    case 'guest': newSession(true); break;
    case 'endGuest': newSession(false); break;
    case 'clearData':
      if (window.confirm(t('clearConfirm'))) {
        data = emptyData();
        persist();
        newSession(false);
      }
      break;
    case 'clearFilters':
      if (favouritesOnly) {
        favouriteSearch = '';
        pageLimit = PAGE_SIZE;
      } else resetFilters();
      filtersOpen = true;
      render();
      app.querySelector<HTMLInputElement>('#search')?.focus();
      break;
    case 'more': {
      const previous = pageLimit;
      pageLimit += PAGE_SIZE;
      renderResults();
      app.querySelectorAll<HTMLButtonElement>('[data-card]')[previous]?.focus();
      break;
    }
  }
});

function controlFor(action: string) {
  return app.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
}

app.addEventListener('input', event => {
  const input = event.target as HTMLInputElement;
  if (input.id === 'search') {
    if (favouritesOnly) favouriteSearch = input.value;
    else search = input.value;
    pageLimit = PAGE_SIZE;
    renderResults();
  } else if (input.type === 'range' && input.dataset.preference) {
    const key = input.dataset.preference;
    const value = input.value + (input.dataset.unit ?? '');
    app.querySelector(`#${key}-value`)!.textContent = value;
    input.setAttribute('aria-valuetext', value);
    preferences = { ...preferences, [key]: input.valueAsNumber };
    if (key === 'fontSize') delete preferences.fontSizeBeforeLarger;
    activeData().preferences = preferences;
    refreshPassage();
    window.clearTimeout(settingTimer);
    settingTimer = window.setTimeout(persist, 100);
  }
});

app.addEventListener('change', event => {
  const input = event.target as HTMLInputElement | HTMLSelectElement;
  switch (input.id) {
    case 'listen-mode':
      speech.stop();
      listenMode = input.value === 'word' ? 'word' : 'sentence';
      resetListeningTarget();
      refreshPassage();
      return;
    case 'listen-rate':
      setPreferences({ ...preferences, speechRate: Number(input.value) as SpeechRate });
      return;
    case 'language':
      language = input.value as Language;
      activeData().passageLanguage = language;
      persist();
      break;
    case 'level': level = input.value; break;
    case 'interface-language': {
      activeData().interfaceLanguage = input.value as 'en' | 'sl';
      const next = defaultPassageLanguage();
      if (language !== next) {
        language = next;
        pageLimit = PAGE_SIZE;
      }
      persist();
      render();
      if (toolsOpen) renderTools();
      showSettings();
      app.querySelector<HTMLSelectElement>('#interface-language')?.focus();
      return;
    }
    case 'extra-letter': {
      const letter = input.value.trim().normalize('NFC');
      const grapheme = new Intl.Segmenter(current?.language, { granularity: 'grapheme' });
      const isSingleLetter = /^\p{L}\p{M}*$/u.test(letter) && [...grapheme.segment(letter)].length === 1;
      input.value = isSingleLetter ? letter.toLocaleLowerCase(current?.language) : preferences.extra;
      if (!letter) input.value = '';
      setPreferences({ ...preferences, extra: input.value });
      return;
    }
    default: {
      const key = input.dataset.preference;
      const letter = input.dataset.letter;
      if (input instanceof HTMLInputElement && input.type === 'checkbox') {
        if (letter) {
          const letters = input.checked ? [...preferences.letters, letter] : preferences.letters.filter(value => value !== letter);
          setPreferences({ ...preferences, letters });
        } else if (key) {
          if (key === 'timedReading' && !input.checked) resetReadingTimer();
          setPreferences({ ...preferences, [key]: input.checked });
          if (current && completed && (key === 'timedReading' || key === 'sentenceAssignment')) {
            app.querySelector('#reading-end')!.innerHTML = renderReadingEnd(current);
          }
        }
      } else if (key === 'font' || key === 'tint') {
        setPreferences({ ...preferences, [key]: input.value });
      }
      return;
    }
  }
  pageLimit = PAGE_SIZE;
  renderResults();
});

window.addEventListener('popstate', () => showRoute());
window.addEventListener('scroll', () => {
  if (!current || completed || guide || highlighting || stroke || listenOpen || quickListening || scrollFrame || performance.now() < ignoreScrollUntil) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    if (quickListening) return;
    const viewportLine = Math.min(innerHeight * .3, Math.max(100, innerHeight - 100));
    const visible = [...app.querySelectorAll<HTMLElement>('[data-sentence]')].find(el => el.getBoundingClientRect().bottom > viewportLine);
    if (!visible) return;
    sentence = Number(visible.dataset.sentence);
    saveBookmark();
  });
}, { passive: true });
window.addEventListener('pagehide', () => { speech.stop(); saveBookmark(); persist(); });

async function enableOffline() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {
    offline = 'offlineUnavailable';
    updateStatus();
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register(new URL(/* @vite-ignore */ '../sw.js', import.meta.url).href);
    const watch = (worker?: ServiceWorker | null) => {
      const update = () => {
        offline = registration.waiting ? 'updateReady' : navigator.serviceWorker.controller ? 'offlineReady'
          : worker?.state === 'redundant' ? 'offlineUnavailable' : 'offlinePreparing';
        updateStatus();
      };
      worker?.addEventListener('statechange', update);
      update();
    };
    registration.addEventListener('updatefound', () => watch(registration.installing));
    navigator.serviceWorker.addEventListener('controllerchange', () => watch());
    watch(registration.installing);
  } catch {
    offline = navigator.serviceWorker.controller ? 'offlineReady' : 'offlineUnavailable';
    updateStatus();
  }
}

async function init() {
  try {
    await loadLibrary();
  } catch {
    app.textContent = 'The library could not load. Refresh the page to try again.';
    return;
  }
  try {
    database = await loadStore();
    data = { ...emptyData(), ...database.data };
  } catch {
    storageError = true;
  }
  guestData = loadGuestSession();
  preferences = { ...defaults, ...activeData().preferences };
  language = defaultPassageLanguage();
  showRoute();
  void enableOffline();
}

void init();
