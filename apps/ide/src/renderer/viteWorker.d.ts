/** Vite's `?worker` imports (Monaco's workers, #14): the default export constructs the bundled worker. */
declare module '*?worker' {
    const WorkerConstructor: new () => Worker;
    export default WorkerConstructor;
}

/** Vite's `?url` imports: the default export is the URL of the bundled asset (the Code-XR logo on the welcome view). */
declare module '*?url' {
    const url: string;
    export default url;
}

/** #261: Monaco's codicon table (an internal module without types): registering it fills the map below. */
declare module 'monaco-editor/base/common/codicons.js' {
    export const Codicon: Readonly<Record<string, { readonly id: string }>>;
}

declare module 'monaco-editor/base/common/codiconsUtil.js' {
    /** Codicon id (`refresh`, `git-commit`) -> its character in the codicon font. */
    export function getCodiconFontCharacters(): Readonly<Record<string, number>>;
}

/**
 * #398: Monaco's menu and command registries (internal modules without
 * types), for the "Code-XR: Analysis" submenu of the editor's own context
 * menu: `addAction` has no submenus. Only what the IDE uses is declared.
 */
declare module 'monaco-editor/platform/actions/common/actions.js' {
    import type { IDisposable } from 'monaco-editor';
    import type { ContextKeyExpression } from 'monaco-editor/platform/contextkey/common/contextkey.js';
    export class MenuId {
        static readonly EditorContext: MenuId;
        constructor(identifier: string);
        readonly id: string;
    }
    interface MenuItemBase {
        readonly group?: string;
        readonly order?: number;
        readonly when?: ContextKeyExpression | undefined;
    }
    export interface MenuCommandItem extends MenuItemBase {
        readonly command: { readonly id: string; readonly title: string; readonly precondition?: ContextKeyExpression | undefined };
    }
    export interface SubmenuItem extends MenuItemBase {
        readonly submenu: MenuId;
        readonly title: string;
    }
    export const MenuRegistry: {
        appendMenuItem(menu: MenuId, item: MenuCommandItem | SubmenuItem): IDisposable;
    };
}

declare module 'monaco-editor/platform/commands/common/commands.js' {
    import type { IDisposable } from 'monaco-editor';
    export const CommandsRegistry: {
        registerCommand(id: string, handler: (accessor: unknown, ...args: unknown[]) => void): IDisposable;
    };
}

declare module 'monaco-editor/platform/contextkey/common/contextkey.js' {
    export interface ContextKeyExpression { readonly type: number }
    export const ContextKeyExpr: {
        has(key: string): ContextKeyExpression;
        equals(key: string, value: string): ContextKeyExpression;
        and(...expressions: (ContextKeyExpression | undefined)[]): ContextKeyExpression | undefined;
    };
}
