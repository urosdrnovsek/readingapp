import type { Passage } from './content';
import { icon } from './icons';
import { passageExcerpt, passageMarkup, readStructure, type Preferences } from './reading';
import { createSequence } from './sequence';
import { enableSentenceDrag } from './sentence-drag';
import type { Message } from './strings';

export function createSentenceAssignment(t: (message: Message) => string) {
  let model: ReturnType<typeof createSequence>;
  let feedback: 'sequenceCorrect' | 'sequenceRetry' | undefined;

  function reset(passage?: Passage) {
    model = passage && createSequence(passage.body, passage.id);
    feedback = undefined;
  }

  function open(dialog: HTMLDialogElement, passage: Passage, preferences: Preferences) {
    if (!model || dialog.open) return;
    const { order, spans, sentences } = model;
    const markup = spans.map(span => {
      const excerpt = passageExcerpt(passage, span);
      return passageMarkup(excerpt, readStructure(excerpt), { preferences, marks: [], wordTargets: false, guide: -1 });
    });
    dialog.dataset.font = preferences.font;
    dialog.style.setProperty('--reading-size', `${preferences.fontSize / 16}rem`);
    dialog.style.setProperty('--line-height', String(preferences.lineHeight));
    dialog.style.setProperty('--letter-spacing', `${preferences.letterSpacing}em`);
    dialog.style.setProperty('--word-spacing', `${preferences.wordSpacing}em`);
    dialog.innerHTML = `<h2 id="sequence-title" tabindex="-1">${t('sequenceTitle')}</h2>
      <p class="sequence-instruction">${t('sequenceHint')}</p>
      <ol id="sequence-items" class="sequence-items"></ol>
      <div class="sequence-footer">
        <p id="sequence-feedback" role="status">${feedback ? t(feedback) : ''}</p>
        <div class="inline-actions sequence-actions">
          <button type="button" class="button primary sequence-check">${t('sequenceCheck')}</button>
          <button type="button" class="button" data-action="close">${t('returnToPassage')}</button>
        </div>
      </div>`;
    const items = dialog.querySelector<HTMLOListElement>('#sequence-items')!;
    const status = dialog.querySelector('#sequence-feedback')!;

    function renderCards() {
      items.innerHTML = order.map((index, position) => {
        const move = (offset: -1 | 1, label: Message) =>
          `<button type="button" class="button sequence-arrow" data-index="${index}" data-offset="${offset}"
            aria-label="${t(label).replace('{position}', String(position + 1))}"${order[position + offset] === undefined ? ' disabled' : ''}>${icon('chevronUp')}</button>`;
        return `<li data-sequence-row="${index}"><div class="sequence-card">
          <p class="sequence-sentence" lang="${passage.language}">${markup[index]}</p>
          <div class="sequence-controls">
            <span class="sequence-grip" aria-hidden="true">${icon('grip')}</span>
            <div class="sequence-moves">${move(-1, 'sequenceUp')}${move(1, 'sequenceDown')}</div>
          </div>
        </div></li>`;
      }).join('');
    }

    function moveCard(from: number, to: number) {
      if (from === to || order[from] === undefined || order[to] === undefined) return;
      const [moved] = order.splice(from, 1);
      order.splice(to, 0, moved);
      feedback = undefined;
      status.textContent = '';
      renderCards();
    }

    items.addEventListener('click', event => {
      const control = (event.target as Element).closest<HTMLButtonElement>('.sequence-arrow');
      if (!control || control.disabled) return;
      const { index, offset } = control.dataset;
      const position = order.indexOf(Number(index));
      const step = Number(offset);
      const next = position + step;
      if (position < 0 || Math.abs(step) !== 1 || order[next] === undefined) return;
      moveCard(position, next);
      const selector = `[data-index="${index}"]`;
      const focused = items.querySelector<HTMLButtonElement>(`${selector}[data-offset="${offset}"]:enabled`)
        ?? items.querySelector<HTMLButtonElement>(`${selector}:enabled`);
      focused?.focus({ preventScroll: true });
      focused?.scrollIntoView({ block: 'nearest' });
    });
    enableSentenceDrag(dialog, items, moveCard);
    dialog.querySelector('.sequence-check')!.addEventListener('click', () => {
      feedback = order.every((index, position) => sentences[index] === sentences[position]) ? 'sequenceCorrect' : 'sequenceRetry';
      status.textContent = t(feedback);
    });
    renderCards();
    dialog.showModal();
    dialog.querySelector<HTMLElement>('h2')?.focus();
  }

  return { reset, open, get available() { return model !== undefined; } };
}
