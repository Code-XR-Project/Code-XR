/**
 * #177: workspace trust in the window. A folder nobody has answered for gets
 * one question, as a notification that stays until it is answered; the
 * status bar shows a shield while the folder is not trusted; "Manage
 * Workspace Trust" (palette, or a click on the shield) changes the answer.
 * The main process holds the decisions and does the gating; this only asks
 * and shows.
 */
import type { CodeXRApi, WorkspaceTrustInfo } from '../shared/api.ts';
import { t } from '../shared/i18n/i18n.ts';
import { restrictedSummary, trustChoices, trustTooltip, type TrustChoice, type TrustPickItem } from './trustChoices.ts';
import { icon } from './dom.ts';
import type { NotificationCenter, NotificationHandle } from './notifications.ts';
import { baseName } from '../shared/baseName.ts';

const SHIELD = 'M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z';

export interface WorkspaceTrustView {
    /** The folder changed (or the window started): reads its trust and asks once if nobody answered. */
    refresh(): Promise<void>;
    manage(): void;
    current(): WorkspaceTrustInfo | null;
}

export function createWorkspaceTrustView(options: {
    readonly api: CodeXRApi['workspace'];
    readonly notifications: NotificationCenter;
    readonly statusItem: HTMLButtonElement;
    readonly pick: (label: string, items: readonly TrustPickItem[], apply: (choice: TrustChoice) => void) => void;
    readonly onError: (message: string) => void;
    /** The trust moved: Git, language servers and tasks follow it. */
    readonly onChange: (info: WorkspaceTrustInfo) => void;
}): WorkspaceTrustView {
    const { api, notifications, statusItem } = options;
    let info: WorkspaceTrustInfo | null = null;
    let question: NotificationHandle | null = null;
    let askedFor: string | null = null;

    statusItem.replaceChildren(icon(SHIELD, 'status-trust-icon'), document.createTextNode(t('trust.restrictedMode')));
    statusItem.addEventListener('click', () => manage());

    function show(next: WorkspaceTrustInfo): void {
        const changed = info?.state !== next.state || info?.folder !== next.folder;
        info = next;
        statusItem.hidden = !next.folder || next.state === 'trusted';
        statusItem.title = trustTooltip(next);
        statusItem.setAttribute('aria-label', statusItem.title);
        statusItem.dataset['state'] = next.state;
        if (next.state !== 'unknown') {
            question?.close();
            question = null;
        } else if (next.folder && askedFor !== next.folder) {
            ask(next);
        }
        if (changed) {
            options.onChange(next);
        }
    }

    function ask(target: WorkspaceTrustInfo): void {
        askedFor = target.folder;
        question?.close();
        question = notifications.notify('warning', t('trust.question', { name: baseName(target.folder ?? '') }), {
            detail: restrictedSummary(),
            timeoutMs: 0,
            actions: [
                { label: t('trust.trustFolder'), run: () => choose('folder') },
                ...(target.parent ? [{ label: t('trust.trustAllIn', { name: baseName(target.parent) }), run: () => choose('parent') }] : []),
                { label: t('trust.restrictedMode'), run: () => choose('restrict') },
            ],
        });
    }

    function choose(choice: TrustChoice): void {
        api.setTrust(choice).then(show, (error: unknown) => options.onError(t('trust.couldNotChange', { error: String(error) })));
    }

    function manage(): void {
        if (!info?.folder) {
            options.onError(t('trust.openFolder'));
            return;
        }
        options.pick(t('trust.pickTitle', { state: trustTooltip(info).split('.')[0] ?? '' }), trustChoices(info), choose);
    }

    api.onDidChangeTrust(show);

    return {
        async refresh() {
            try {
                show(await api.trust());
            } catch (error) {
                options.onError(t('trust.couldNotRead', { error: String(error) }));
            }
        },
        manage,
        current: () => info,
    };
}
