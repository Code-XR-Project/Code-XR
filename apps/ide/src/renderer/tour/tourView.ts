import { el } from '../dom.ts';
import type { ViewId } from '../workbench.ts';
import {
    currentStep, placePopover, reduceTour, spotlightRect, stepPosition, TOUR_CLOSED, tourKeyAction,
    type Rect, type Side, type StepApplies, type TourAction, type TourState, type TourStepId,
} from './tourModel.ts';
import { fillTourString, paletteKeys, TOUR_STRINGS } from './tourStrings.ts';
import './tour.css';

/**
 * The welcome card and the guided tour (CI12, #404). A layer over the
 * workbench dims everything but the part a step is about (a spotlight cut out
 * of the dimming), and a card beside it says what that part is for. The
 * model (tourModel.ts) decides the steps, the moves and the placement; this
 * draws them, shows the side-bar view a step needs and gives the workbench
 * back as it was at the end.
 *
 * The scene is a native view drawn over the page, so nothing could dim or
 * cover it: `suspendScene` takes it off the screen for as long as the tour is
 * open, and its column is highlighted as the page lays it out.
 */
export interface GuidedTourDeps {
    readonly platform: () => string;
    readonly logoUrl: string;
    /** The side-bar view shown now, or null when the side bar is hidden. */
    currentView(): ViewId | null;
    showView(id: ViewId): void;
    setSideBarVisible(visible: boolean): void;
    /** Zen mode hides the side bar whatever a step asks. */
    isZen(): boolean;
    suspendScene(suspended: boolean): void;
    /** The tour was taken to its end or skipped: it does not open on its own again. */
    markDone(how: 'completed' | 'skipped'): void;
}

export interface GuidedTour {
    /** Opens the welcome card (Help: Start the Guided Tour, or the first launch). */
    start(): void;
    readonly isOpen: boolean;
    /** The launch animation plays over the workbench: the tour steps aside until `release`. */
    hold(): void;
    release(): void;
}

/** The side-bar view each step shows first. */
const STEP_VIEW: Partial<Record<TourStepId, ViewId>> = { chats: 'chats', explorer: 'explorer', codexr: 'codexr' };
/** The parts of the workbench, by step; the first one laid out wins. */
const STEP_TARGETS: Record<TourStepId, readonly string[]> = {
    'activity-bar': ['.activity-bar'],
    chats: ['.side-bar'],
    explorer: ['.side-bar'],
    codexr: ['.side-bar'],
    editor: ['.editor-area'],
    live: ['.scene-area', '.af-dock'],
    'status-bar': ['.status-bar'],
    palette: [],
};
const STEP_SIDES: Record<TourStepId, readonly Side[]> = {
    'activity-bar': ['right'],
    chats: ['right', 'bottom'],
    explorer: ['right', 'bottom'],
    codexr: ['right', 'bottom'],
    editor: ['left', 'right'],
    live: ['left', 'bottom'],
    'status-bar': ['top'],
    palette: [],
};
const CARD_WIDTH = 340;
const WELCOME_WIDTH = 460;
const PAD = 4;
const EDGE = 2;
const GAP = 14;
const MARGIN = 12;
const MIN_WIDTH = 240;

let nextId = 0;

function shown(element: Element | null): element is HTMLElement {
    if (!(element instanceof HTMLElement) || element.hidden) {
        return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
}

export function createGuidedTour(deps: GuidedTourDeps): GuidedTour {
    const ids = { title: `tour-title-${nextId}`, text: `tour-text-${nextId++}` };
    let state: TourState = TOUR_CLOSED;
    let held = false;
    let returnFocus: HTMLElement | null = null;
    let before: { readonly view: ViewId | null } | null = null;
    let frame = 0;
    // The target can move without the window resizing (a scene opens, a view finishes loading).
    const watcher = new ResizeObserver(() => schedulePlace());
    let observed: HTMLElement | null = null;

    const spotlight = el('div', { className: 'tour-spotlight', attrs: { 'aria-hidden': 'true', 'data-testid': 'tour-spotlight' } });
    const card = el('section', {
        className: 'tour-card',
        attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': ids.title, 'aria-describedby': ids.text, 'data-testid': 'tour-card' },
    });
    const announcer = el('div', { className: 'sr-only', attrs: { role: 'status' } });
    const layer = el('div', { className: 'tour-layer', attrs: { 'data-testid': 'tour' } }, [spotlight, card, announcer]);

    const applies: StepApplies = (id) => {
        if (STEP_VIEW[id]) {
            return !deps.isZen() && document.querySelector('.side-bar') !== null;
        }
        const selectors = STEP_TARGETS[id];
        return selectors.length === 0 || selectors.some((selector) => shown(document.querySelector(selector)));
    };

    function target(id: TourStepId): HTMLElement | null {
        for (const selector of STEP_TARGETS[id]) {
            const found = document.querySelector(selector);
            if (shown(found)) {
                return found;
            }
        }
        return null;
    }

    function button(className: string, text: string, testId: string, run: () => void): HTMLButtonElement {
        const node = el('button', { className, text, attrs: { type: 'button', 'data-testid': testId } });
        node.addEventListener('click', run);
        return node;
    }

    function welcomeCard(): HTMLElement {
        const logo = el('span', { className: 'tour-logo', attrs: { 'aria-hidden': 'true' } });
        logo.style.setProperty('--logo-url', `url("${deps.logoUrl}")`);
        const strings = TOUR_STRINGS.welcome;
        const skip = button('secondary-button', strings.skip, 'tour-skip', () => dispatch({ type: 'skip' }));
        skip.title = strings.skipTitle;
        // The wordmark's "XR" in the accent, as on the welcome screen.
        const [head = '', ...rest] = strings.title.split('XR');
        const title = el('h2', { className: 'tour-welcome-title', attrs: { id: ids.title } }, rest.length > 0
            ? [document.createTextNode(head), el('span', { className: 'accent', text: 'XR' }), document.createTextNode(rest.join('XR'))]
            : [document.createTextNode(strings.title)]);
        return el('div', { className: 'tour-welcome' }, [
            el('div', { className: 'tour-emblem', attrs: { 'aria-hidden': 'true' } }, [el('span', { className: 'tour-orbit' }), el('span', { className: 'tour-orbit is-inner' }), logo]),
            title,
            el('div', { attrs: { id: ids.text } }, [
                el('p', { className: 'tour-lead', text: strings.lead }),
                el('p', { className: 'muted tour-text', text: strings.body }),
            ]),
            el('div', { className: 'tour-actions' }, [
                skip,
                button('primary-button', strings.start, 'tour-start', () => dispatch({ type: 'begin' })),
            ]),
        ]);
    }

    function stepCard(id: TourStepId): HTMLElement {
        const strings = TOUR_STRINGS.steps[id];
        const position = stepPosition(state, applies);
        const back = button('secondary-button', TOUR_STRINGS.back, 'tour-back', () => dispatch({ type: 'back' }));
        back.disabled = position.isFirst;
        const next = button('primary-button', position.isLast ? TOUR_STRINGS.done : TOUR_STRINGS.next, 'tour-next', () => dispatch({ type: 'next' }));
        const dots = el('span', { className: 'tour-dots', attrs: { 'aria-hidden': 'true' } },
            Array.from({ length: position.total }, (_, index) => el('span', { className: index + 1 === position.current ? 'tour-dot is-current' : index + 1 < position.current ? 'tour-dot is-done' : 'tour-dot' })));
        return el('div', { className: 'tour-step', attrs: { 'data-step': id } }, [
            el('div', { className: 'tour-step-head' }, [
                el('span', { className: 'tour-counter', text: fillTourString(TOUR_STRINGS.counter, { current: position.current, total: position.total }) }),
                dots,
            ]),
            el('h2', { className: 'tour-title', text: strings.title, attrs: { id: ids.title } }),
            el('p', { className: 'tour-text', text: fillTourString(strings.text, { keys: paletteKeys(deps.platform()) }), attrs: { id: ids.text } }),
            el('div', { className: 'tour-actions' }, [
                button('af-link-button tour-skip', TOUR_STRINGS.skip, 'tour-skip', () => dispatch({ type: 'skip' })),
                el('span', { className: 'tour-spacer' }),
                back,
                next,
            ]),
        ]);
    }

    function viewport(): { width: number; height: number } {
        return { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
    }

    /** Places the card (and the spotlight) for the current state; measured, so called after layout. */
    function place(): void {
        if (state.phase === 'closed') {
            return;
        }
        const id = currentStep(state);
        const element = id ? target(id) : null;
        if (element !== observed) {
            // Observing fires once at once: only a new target is observed, or this would loop.
            watcher.disconnect();
            observed = element;
            if (element) {
                watcher.observe(element);
            }
        }
        const view = viewport();
        let hole: Rect | null = null;
        if (element) {
            const rect = element.getBoundingClientRect();
            // EDGE keeps the ring of a target touching the window's edge on screen.
            hole = spotlightRect({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }, PAD, view, EDGE);
        }
        layer.classList.toggle('has-spotlight', hole !== null);
        if (hole) {
            spotlight.style.left = `${hole.left}px`;
            spotlight.style.top = `${hole.top}px`;
            spotlight.style.width = `${hole.width}px`;
            spotlight.style.height = `${hole.height}px`;
        }
        const width = state.phase === 'welcome' ? WELCOME_WIDTH : CARD_WIDTH;
        const prefer = id ? STEP_SIDES[id] : [];
        // Twice: a card narrowed to fit beside its target is taller than it was.
        let placement = measureAndPlace(width, hole, prefer, view);
        if (placement.width !== Math.min(width, view.width - 2 * MARGIN)) {
            placement = measureAndPlace(placement.width, hole, prefer, view);
        }
        card.style.left = `${Math.round(placement.left)}px`;
        card.style.top = `${Math.round(placement.top)}px`;
        card.style.width = `${Math.round(placement.width)}px`;
        card.dataset['side'] = placement.side;
    }

    function measureAndPlace(width: number, hole: Rect | null, prefer: readonly Side[], view: { width: number; height: number }): ReturnType<typeof placePopover> {
        card.style.width = `${Math.min(width, view.width - 2 * MARGIN)}px`;
        const height = card.getBoundingClientRect().height;
        return placePopover({ target: hole, size: { width, height }, viewport: view, gap: GAP, margin: MARGIN, minWidth: MIN_WIDTH, prefer });
    }

    function schedulePlace(): void {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(place);
    }

    function render(): void {
        const id = currentStep(state);
        layer.dataset['phase'] = state.phase;
        if (id && STEP_VIEW[id]) {
            deps.showView(STEP_VIEW[id]);
        }
        card.replaceChildren(id ? stepCard(id) : welcomeCard());
        if (id) {
            const position = stepPosition(state, applies);
            announcer.textContent = `${fillTourString(TOUR_STRINGS.counter, { current: position.current, total: position.total })}: ${TOUR_STRINGS.steps[id].title}`;
        } else {
            announcer.textContent = '';
        }
        place();
        schedulePlace();
        card.querySelector<HTMLButtonElement>('.primary-button')?.focus();
    }

    function dispatch(action: TourAction): void {
        const transition = reduceTour(state, action, applies);
        if (transition.state === state) {
            return;
        }
        state = transition.state;
        if (transition.ended) {
            deps.markDone(transition.ended);
            close();
            return;
        }
        render();
    }

    function focusables(): HTMLElement[] {
        return [...card.querySelectorAll<HTMLElement>('button:not(:disabled)')];
    }

    const onKey = (event: KeyboardEvent): void => {
        if (state.phase === 'closed' || held) {
            return;
        }
        if (event.key === 'Tab') {
            // The focus stays in the card while the tour is open.
            const list = focusables();
            const first = list[0];
            const last = list[list.length - 1];
            if (!first || !last) {
                return;
            }
            const active = document.activeElement;
            const inside = active instanceof HTMLElement && card.contains(active);
            if (!inside || (event.shiftKey && active === first) || (!event.shiftKey && active === last)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
            }
            event.stopPropagation();
            return;
        }
        const onButton = event.target instanceof HTMLButtonElement && card.contains(event.target);
        const action = tourKeyAction(event.key, onButton);
        if (action === null) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat && action === 'skip') {
            return;
        }
        dispatch({ type: action });
    };
    const onResize = (): void => schedulePlace();
    // A click outside the card returns the focus to it rather than to the dimmed workbench.
    layer.addEventListener('mousedown', (event) => {
        if (!card.contains(event.target as Node)) {
            event.preventDefault();
            card.querySelector<HTMLButtonElement>('.primary-button')?.focus();
        }
    });

    function open(): void {
        const active = document.activeElement;
        returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
        before = { view: deps.currentView() };
        deps.suspendScene(true);
        document.body.append(layer);
        layer.hidden = held;
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', onResize);
    }

    function close(): void {
        state = TOUR_CLOSED;
        cancelAnimationFrame(frame);
        watcher.disconnect();
        observed = null;
        window.removeEventListener('keydown', onKey, true);
        window.removeEventListener('resize', onResize);
        layer.remove();
        // The side bar shows what it showed before the tour.
        const restore = before;
        before = null;
        if (restore?.view) {
            deps.showView(restore.view);
        } else if (restore) {
            deps.setSideBarVisible(false);
        }
        deps.suspendScene(false);
        if (returnFocus?.isConnected) {
            returnFocus.focus();
        }
        returnFocus = null;
    }

    return {
        start(): void {
            if (state.phase === 'closed') {
                open();
            }
            state = reduceTour(state, { type: 'open' }, applies).state;
            render();
        },
        get isOpen() {
            return state.phase !== 'closed';
        },
        hold(): void {
            held = true;
            layer.hidden = true;
        },
        release(): void {
            held = false;
            if (state.phase !== 'closed') {
                layer.hidden = false;
                render();
            }
        },
    };
}
