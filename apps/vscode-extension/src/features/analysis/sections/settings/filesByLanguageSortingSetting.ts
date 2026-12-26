import * as vscode from 'vscode';
import type { AnalysisConfigurationStorage } from '../../../../core/analysis/configuration/analysisConfigurationStorage';
import type {
    FilesByLanguageSortingConfig,
    FilesSortBy,
    LanguageGroupSortBy,
} from '../../../../core/analysis/configuration/analysisConfiguration';
import { type AnalysisSetting, settingRow } from './settingModel';

type Direction = 'ascending' | 'descending';

interface SortOption<By> {
    label: string;
    sortBy: By;
    direction: Direction;
}

const GROUP_OPTIONS: readonly SortOption<LanguageGroupSortBy>[] = [
    { label: 'Alphabetical Ascending', sortBy: 'alphabetical', direction: 'ascending' },
    { label: 'Alphabetical Descending', sortBy: 'alphabetical', direction: 'descending' },
    { label: 'File Count Ascending', sortBy: 'fileCount', direction: 'ascending' },
    { label: 'File Count Descending', sortBy: 'fileCount', direction: 'descending' },
];

const FILE_OPTIONS: readonly SortOption<FilesSortBy>[] = [
    { label: 'Alphabetical Ascending', sortBy: 'alphabetical', direction: 'ascending' },
    { label: 'Alphabetical Descending', sortBy: 'alphabetical', direction: 'descending' },
    { label: 'Last Modified Ascending (Oldest First)', sortBy: 'lastModified', direction: 'ascending' },
    { label: 'Last Modified Descending (Newest First)', sortBy: 'lastModified', direction: 'descending' },
];

const PRIMARY = 'codeXR.analysis.selectLanguageGroupPrimarySorting';
const SECONDARY = 'codeXR.analysis.selectLanguageGroupSecondarySorting';
const FILES = 'codeXR.analysis.selectFilesSorting';

async function update(storage: AnalysisConfigurationStorage, changes: Partial<FilesByLanguageSortingConfig>): Promise<void> {
    await storage.setFilesByLanguageSorting({ ...await storage.getFilesByLanguageSorting(), ...changes });
}

async function choosePrimary(storage: AnalysisConfigurationStorage, refresh: () => void): Promise<void> {
    const { languageGroupSecondarySortBy: secondary } = await storage.getFilesByLanguageSorting();
    const picked = await vscode.window.showQuickPick(GROUP_OPTIONS, {
        placeHolder: 'Select primary sorting for language groups',
        title: 'Language Groups Primary Sorting',
    });
    if (!picked) {
        return;
    }
    const clash = secondary === picked.sortBy;
    await update(storage, {
        languageGroupSortBy: picked.sortBy,
        languageGroupSortDirection: picked.direction,
        ...(clash ? { languageGroupSecondarySortBy: undefined, languageGroupSecondarySortDirection: undefined } : {}),
    });
    if (clash) {
        void vscode.window.showInformationMessage('Secondary sorting reset to None to avoid conflict with primary sorting');
    }
    refresh();
    void vscode.window.showInformationMessage(`Language groups primary sorting changed to: ${picked.label}`);
}

async function chooseSecondary(storage: AnalysisConfigurationStorage, refresh: () => void): Promise<void> {
    const { languageGroupSortBy: primary } = await storage.getFilesByLanguageSorting();
    const none = { label: 'None', sortBy: undefined, direction: undefined };
    const picked = await vscode.window.showQuickPick([none, ...GROUP_OPTIONS.filter(({ sortBy }) => sortBy !== primary)], {
        placeHolder: 'Select secondary sorting for language groups (optional)',
        title: 'Language Groups Secondary Sorting',
    });
    if (!picked) {
        return;
    }
    await update(storage, { languageGroupSecondarySortBy: picked.sortBy, languageGroupSecondarySortDirection: picked.direction });
    refresh();
    void vscode.window.showInformationMessage(picked.sortBy
        ? `Language groups secondary sorting changed to: ${picked.label}`
        : 'Language groups secondary sorting disabled');
}

async function chooseFiles(storage: AnalysisConfigurationStorage, refresh: () => void): Promise<void> {
    const picked = await vscode.window.showQuickPick(FILE_OPTIONS, {
        placeHolder: 'Select sorting for files within language groups',
        title: 'Files Sorting',
    });
    if (picked) {
        await update(storage, { filesSortBy: picked.sortBy, filesSortDirection: picked.direction });
        refresh();
        void vscode.window.showInformationMessage(`Files sorting changed to: ${picked.label}`);
    }
}

/** How the Files by Language section sorts its groups and the files in each one. */
export function filesByLanguageSortingSetting(storage: AnalysisConfigurationStorage): AnalysisSetting {
    return {
        async row() {
            const sorting = await storage.getFilesByLanguageSorting();
            const secondary = sorting.languageGroupSecondarySortBy
                ? `, ${sorting.languageGroupSecondarySortBy} ${sorting.languageGroupSecondarySortDirection}`
                : '';
            return settingRow({
                label: 'Files by Language Sorting',
                icon: ['list-filter'],
                tooltip: `Groups: ${sorting.languageGroupSortBy} ${sorting.languageGroupSortDirection}${secondary} | Files: ${sorting.filesSortBy} ${sorting.filesSortDirection}`,
                description: 'Configure sorting for Files by Language section',
                contextValue: 'filesByLanguageSortingSetting',
                opens: true,
            });
        },
        children: {
            of: 'filesByLanguageSortingSetting',
            async rows() {
                const sorting = await storage.getFilesByLanguageSorting();
                const secondary = sorting.languageGroupSecondarySortBy
                    ? `${sorting.languageGroupSecondarySortBy} (${sorting.languageGroupSecondarySortDirection})`
                    : 'None';
                return [
                    settingRow({
                        label: `Language Groups Primary: ${sorting.languageGroupSortBy} (${sorting.languageGroupSortDirection})`,
                        icon: ['menu'],
                        tooltip: 'Primary sorting for language groups',
                        description: 'Click to change primary sorting for language groups',
                        contextValue: 'languageGroupPrimarySorting',
                        command: [PRIMARY, 'Select Language Group Primary Sorting'],
                    }),
                    settingRow({
                        label: `Language Groups Secondary: ${secondary}`,
                        icon: ['menu'],
                        tooltip: 'Secondary sorting for language groups',
                        description: 'Click to change secondary sorting for language groups',
                        contextValue: 'languageGroupSecondarySorting',
                        command: [SECONDARY, 'Select Language Group Secondary Sorting'],
                    }),
                    settingRow({
                        label: `Files: ${sorting.filesSortBy} (${sorting.filesSortDirection})`,
                        icon: ['file-text'],
                        tooltip: 'Sorting for files within language groups',
                        description: 'Click to change file sorting within language groups',
                        contextValue: 'filesSorting',
                        command: [FILES, 'Select Files Sorting'],
                    }),
                ];
            },
        },
        commands: (refresh) => [
            { id: PRIMARY, module: 'ANALYSIS', description: 'Select primary sorting for language groups', handler: () => choosePrimary(storage, refresh) },
            { id: SECONDARY, module: 'ANALYSIS', description: 'Select secondary sorting for language groups', handler: () => chooseSecondary(storage, refresh) },
            { id: FILES, module: 'ANALYSIS', description: 'Select sorting for files within language groups', handler: () => chooseFiles(storage, refresh) },
        ],
    };
}
