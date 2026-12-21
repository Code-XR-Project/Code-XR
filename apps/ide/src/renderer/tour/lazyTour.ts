/** What main.ts uses of the guided tour (tourView.ts's GuidedTour). */
export interface LazyTour {
    start(): void;
    readonly isOpen: boolean;
    hold(): void;
    release(): void;
}

/**
 * #518: the guided tour (its view, strings and CSS) loads when it first opens
 * (the first launch, or Help: Start the Guided Tour), not with the page:
 * main.ts passes `() => import('./tour/tourView.ts')`. Until then a hold from
 * the launch animation is only remembered, and handed to the tour if it loads
 * while the animation still plays. No DOM: unit-tested.
 */
export function lazyGuidedTour<Deps>(deps: Deps, load: () => Promise<{ createGuidedTour(deps: Deps): LazyTour }>): LazyTour {
    let tour: LazyTour | null = null;
    let loading: Promise<LazyTour> | null = null;
    let held = false;
    const loaded = (): Promise<LazyTour> => {
        loading ??= load().then((module) => {
            const created = module.createGuidedTour(deps);
            tour = created;
            if (held) {
                created.hold();
            }
            return created;
        });
        return loading;
    };
    return {
        start() {
            if (tour) {
                tour.start();
                return;
            }
            loaded().then((ready) => ready.start(), (error: unknown) => console.error('[codexr] The guided tour could not load:', error));
        },
        get isOpen() {
            return tour?.isOpen ?? false;
        },
        hold() {
            held = true;
            tour?.hold();
        },
        release() {
            held = false;
            tour?.release();
        },
    };
}
