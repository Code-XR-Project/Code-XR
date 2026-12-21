/**
 * The guided tour's model (CI12, #404): its steps, the welcome / step / closed
 * state and how Next, Back and Skip move it, which steps apply in the current
 * layout, whether it opens on its own, the keys, and where the popover goes
 * beside its target. No DOM, so it is unit-tested in Node
 * (test/tour.test.ts); tourView.ts only draws what this says.
 */

/** The parts of the workbench the tour shows, in order. */
export const TOUR_STEP_IDS = ['activity-bar', 'chats', 'explorer', 'codexr', 'editor', 'live', 'status-bar', 'palette'] as const;
export type TourStepId = (typeof TOUR_STEP_IDS)[number];

/** Where "the tour was taken or skipped" is remembered (the renderer's localStorage, like the Get started guide). */
export const TOUR_DONE_KEY = 'codexr.tour.done';
/** How long the first launch waits before the welcome, so the folder's automatic analysis (and its animation) can start first. */
export const TOUR_SETTLE_MS = 1500;
/** The setting that lets the welcome open on its own (the smoke run turns it off). */
export const TOUR_SETTING = 'workbench.welcomeTour';

export type TourPhase = 'closed' | 'welcome' | 'step';

export interface TourState {
    readonly phase: TourPhase;
    /** Index into `TOUR_STEP_IDS` while `phase` is `step`. */
    readonly index: number;
}

export const TOUR_CLOSED: TourState = { phase: 'closed', index: -1 };

export type TourAction = { readonly type: 'open' } | { readonly type: 'begin' } | { readonly type: 'next' } | { readonly type: 'back' } | { readonly type: 'skip' };

export interface TourTransition {
    readonly state: TourState;
    /** Set when this action closed the tour: taken to the end, or skipped. */
    readonly ended: 'completed' | 'skipped' | null;
}

/** Whether a step can be shown now (its part of the workbench exists in this layout). */
export type StepApplies = (id: TourStepId) => boolean;

function find(from: number, direction: 1 | -1, applies: StepApplies): number {
    for (let index = from; index >= 0 && index < TOUR_STEP_IDS.length; index += direction) {
        const id = TOUR_STEP_IDS[index];
        if (id !== undefined && applies(id)) {
            return index;
        }
    }
    return -1;
}

export function reduceTour(state: TourState, action: TourAction, applies: StepApplies): TourTransition {
    const stay: TourTransition = { state, ended: null };
    switch (action.type) {
        case 'open':
            return { state: { phase: 'welcome', index: -1 }, ended: null };
        case 'skip':
            return state.phase === 'closed' ? stay : { state: TOUR_CLOSED, ended: 'skipped' };
        case 'begin': {
            if (state.phase !== 'welcome') {
                return stay;
            }
            const first = find(0, 1, applies);
            return first < 0 ? { state: TOUR_CLOSED, ended: 'completed' } : { state: { phase: 'step', index: first }, ended: null };
        }
        case 'next': {
            if (state.phase === 'welcome') {
                return reduceTour(state, { type: 'begin' }, applies);
            }
            if (state.phase !== 'step') {
                return stay;
            }
            const next = find(state.index + 1, 1, applies);
            return next < 0 ? { state: TOUR_CLOSED, ended: 'completed' } : { state: { phase: 'step', index: next }, ended: null };
        }
        case 'back': {
            if (state.phase !== 'step') {
                return stay;
            }
            const previous = find(state.index - 1, -1, applies);
            return previous < 0 ? stay : { state: { phase: 'step', index: previous }, ended: null };
        }
    }
}

export function currentStep(state: TourState): TourStepId | null {
    return state.phase === 'step' ? TOUR_STEP_IDS[state.index] ?? null : null;
}

export interface StepPosition {
    /** 1-based, among the steps that apply. */
    readonly current: number;
    readonly total: number;
    readonly isFirst: boolean;
    readonly isLast: boolean;
}

export function stepPosition(state: TourState, applies: StepApplies): StepPosition {
    const shown = TOUR_STEP_IDS.map((id, index) => ({ id, index })).filter((step) => applies(step.id));
    const at = shown.findIndex((step) => step.index === state.index);
    const current = at < 0 ? 0 : at + 1;
    return { current, total: shown.length, isFirst: current <= 1, isLast: current === shown.length };
}

/** The welcome opens on its own only while the setting allows it and the tour was never taken or skipped. */
export function shouldAutoStartTour(options: { readonly enabled: boolean; readonly done: string | null }): boolean {
    return options.enabled && options.done === null;
}

/**
 * What a key does while the tour is open. Enter on one of the card's buttons
 * is left to the button (Back must go back), so it only means Next elsewhere.
 */
export function tourKeyAction(key: string, onButton: boolean): 'next' | 'back' | 'skip' | null {
    switch (key) {
        case 'Escape':
            return 'skip';
        case 'ArrowRight':
            return 'next';
        case 'ArrowLeft':
            return 'back';
        case 'Enter':
            return onButton ? null : 'next';
        default:
            return null;
    }
}

// ---- Placement ----------------------------------------------------------

export interface Rect {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}

export type Side = 'right' | 'left' | 'bottom' | 'top';

export interface Placement {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    /** `inside`: no side had room, the card sits in a corner of a target that fills the window; `center`: no target. */
    readonly side: Side | 'inside' | 'center';
}

export interface PlacementInput {
    /** The highlighted area (already padded), or null for a step without one. */
    readonly target: Rect | null;
    /** The card's preferred width and its height at that width. */
    readonly size: { readonly width: number; readonly height: number };
    readonly viewport: { readonly width: number; readonly height: number };
    /** Space between the target and the card. */
    readonly gap: number;
    /** Space the card keeps from the window's edges. */
    readonly margin: number;
    /** The card may narrow to this to fit beside its target. */
    readonly minWidth: number;
    /** Sides tried in order. */
    readonly prefer: readonly Side[];
}

function clamp(value: number, low: number, high: number): number {
    return Math.max(low, Math.min(value, Math.max(low, high)));
}

/**
 * Where the popover goes: on the first preferred side with room for it,
 * never over the target and always inside the window. A target that leaves
 * no room on any side (the editor area with the side bar hidden) gets the
 * card in its own bottom-right corner, the one fallback that overlaps.
 */
export function placePopover(input: PlacementInput): Placement {
    const { target, size, viewport, gap, margin, minWidth } = input;
    const fullWidth = Math.min(size.width, viewport.width - 2 * margin);
    const height = size.height;
    const maxTop = viewport.height - margin - height;
    if (!target) {
        return { left: Math.max(margin, (viewport.width - fullWidth) / 2), top: Math.max(margin, (viewport.height - height) / 2), width: fullWidth, side: 'center' };
    }
    const right = target.left + target.width;
    const bottom = target.top + target.height;
    const centreY = clamp(target.top + target.height / 2 - height / 2, margin, maxTop);
    const fitsHeight = height <= viewport.height - 2 * margin;
    for (const side of input.prefer) {
        if (side === 'right' || side === 'left') {
            const room = side === 'right' ? viewport.width - margin - (right + gap) : target.left - gap - margin;
            const width = Math.min(fullWidth, room);
            if (fitsHeight && width >= Math.min(minWidth, fullWidth)) {
                return { left: side === 'right' ? right + gap : target.left - gap - width, top: centreY, width, side };
            }
        } else {
            const room = side === 'bottom' ? viewport.height - margin - (bottom + gap) : target.top - gap - margin;
            if (room >= height) {
                const left = clamp(target.left + target.width / 2 - fullWidth / 2, margin, viewport.width - margin - fullWidth);
                return { left, top: side === 'bottom' ? bottom + gap : target.top - gap - height, width: fullWidth, side };
            }
        }
    }
    const left = clamp(right - gap - fullWidth, margin, viewport.width - margin - fullWidth);
    const top = clamp(bottom - gap - height, margin, maxTop);
    return { left, top, width: fullWidth, side: 'inside' };
}

/** The spotlight's hole: the target grown by `pad`, kept `edge` inside the window. */
export function spotlightRect(target: Rect, pad: number, viewport: { readonly width: number; readonly height: number }, edge = 0): Rect {
    const left = Math.max(edge, target.left - pad);
    const top = Math.max(edge, target.top - pad);
    const right = Math.min(viewport.width - edge, target.left + target.width + pad);
    const bottom = Math.min(viewport.height - edge, target.top + target.height + pad);
    return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/** Whether two rectangles overlap (touching edges do not). */
export function overlaps(a: Rect, b: Rect): boolean {
    return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}
