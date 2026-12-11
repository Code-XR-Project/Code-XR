import { el } from '../dom.ts';
import type { ConnectorCard } from './connectorsModel.ts';

/**
 * #708: one connector as a card: monogram tile, name and kind, a status dot
 * with its word (never colour alone), a short description, an alert strip
 * when it failed, a few facts, and its actions below. Shared by the
 * Connectors page and the provider cards of providersSection.ts.
 */
export function connectorCardElement(card: ConnectorCard, actions: readonly HTMLElement[] = []): HTMLElement {
    const nameId = `cn-card-${card.key.replace(/[^a-z0-9-]/gi, '-')}-${++cardCounter}`;
    const facts = card.facts.length > 0
        ? [el('dl', { className: 'cn-facts' }, card.facts.flatMap((fact) => [
            el('dt', { text: fact.label }),
            el('dd', { className: fact.mono ? 'cn-mono' : '', text: fact.value, attrs: { title: fact.value } }),
        ]))]
        : [];
    return el('article', {
        className: 'ui-card cn-card',
        attrs: { 'aria-labelledby': nameId, 'data-connector': card.key, 'data-kind': card.kind, 'data-health': card.health, 'data-tone': card.tone, 'data-testid': 'cn-card' },
    }, [
        el('header', { className: 'cn-card-head' }, [
            el('span', { className: 'cn-tile', text: card.monogram, attrs: { 'aria-hidden': 'true', 'data-kind': card.kind } }),
            el('div', { className: 'cn-card-title' }, [
                el('h4', { className: 'cn-card-name', text: card.name, attrs: { id: nameId, title: card.name } }),
                el('span', { className: 'cn-card-kind', text: card.kindLabel }),
            ]),
            statusElement(card.tone, card.statusWord),
        ]),
        ...(card.description ? [el('p', { className: 'cn-card-text', text: card.description })] : []),
        ...(card.problem ? [el('p', { className: 'cn-problem', text: card.problem, attrs: { role: 'note' } })] : []),
        ...facts,
        ...(actions.length > 0 ? [el('div', { className: 'cn-card-actions' }, [...actions])] : []),
    ]);
}

let cardCounter = 0;

/** A small dot and the word that says the same thing. */
export function statusElement(tone: ConnectorCard['tone'], word: string): HTMLElement {
    return el('span', { className: 'cn-status', attrs: { 'data-tone': tone, 'data-testid': 'cn-status' } }, [
        el('span', { className: `ui-dot is-${tone} cn-dot`, attrs: { 'aria-hidden': 'true' } }),
        el('span', { className: 'cn-status-word', text: word }),
    ]);
}
