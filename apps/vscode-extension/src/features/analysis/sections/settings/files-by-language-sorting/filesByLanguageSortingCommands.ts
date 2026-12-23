/**
 * Files by Language Sorting Commands
 * Commands for configuring Files by Language sorting
 */

import * as vscode from 'vscode';
import type { ExtensionCommandRegistration } from '../../../../../platform/commands/commandRegistry';
import { FilesByLanguageSortingSetting } from './filesByLanguageSorting';
import { AnalysisConfigurationStorage } from '../../../../../core/analysis/configuration/analysisConfigurationStorage';
import {
    LanguageGroupSortBy,
    LanguageGroupSortDirection,
    FilesSortBy,
    FilesSortDirection
} from '../../../../../core/analysis/configuration/analysisConfiguration';
import { getLogger } from '../../../../../platform/logging/sink';

const logger = getLogger('ANALYSIS');

export class FilesByLanguageSortingCommands {

    /**
     * Get Files by Language Sorting command registrations
     */
    static getCommandRegistrations(
        context: vscode.ExtensionContext,
        filesByLanguageSortingSetting: FilesByLanguageSortingSetting,
        refreshCallback: () => void
    ): ExtensionCommandRegistration[] {
        logger.debug('Collecting Files by Language Sorting command registrations');

        const commandRegistrations: ExtensionCommandRegistration[] = [
            // Language Group Primary Sorting
            {
                id: 'codeXR.analysis.selectLanguageGroupPrimarySorting',
                module: 'ANALYSIS',
                handler: async () => {
                    await FilesByLanguageSortingCommands.selectLanguageGroupPrimarySorting(context, filesByLanguageSortingSetting, refreshCallback);
                },
                description: 'Select primary sorting for language groups'
            },

            // Language Group Secondary Sorting
            {
                id: 'codeXR.analysis.selectLanguageGroupSecondarySorting',
                module: 'ANALYSIS',
                handler: async () => {
                    await FilesByLanguageSortingCommands.selectLanguageGroupSecondarySorting(context, filesByLanguageSortingSetting, refreshCallback);
                },
                description: 'Select secondary sorting for language groups'
            },

            // Files Sorting
            {
                id: 'codeXR.analysis.selectFilesSorting',
                module: 'ANALYSIS',
                handler: async () => {
                    await FilesByLanguageSortingCommands.selectFilesSorting(filesByLanguageSortingSetting, refreshCallback);
                },
                description: 'Select sorting for files within language groups'
            }
        ];

        logger.debug(() => `Collected ${commandRegistrations.length} Files by Language Sorting command registrations`);
        return commandRegistrations;
    }

    /**
     * Show picker for language group primary sorting
     */
    private static async selectLanguageGroupPrimarySorting(
        context: vscode.ExtensionContext,
        setting: FilesByLanguageSortingSetting,
        refreshCallback: () => void
    ): Promise<void> {
        logger.debug('Showing language group primary sorting picker');

        // Get current configuration to check for conflicts
        const storage = AnalysisConfigurationStorage.getInstance(context);
        const currentConfig = await storage.getFilesByLanguageSorting();

        const options = [
            { label: 'Alphabetical Ascending', sortBy: 'alphabetical' as LanguageGroupSortBy, direction: 'ascending' as LanguageGroupSortDirection },
            { label: 'Alphabetical Descending', sortBy: 'alphabetical' as LanguageGroupSortBy, direction: 'descending' as LanguageGroupSortDirection },
            { label: 'File Count Ascending', sortBy: 'fileCount' as LanguageGroupSortBy, direction: 'ascending' as LanguageGroupSortDirection },
            { label: 'File Count Descending', sortBy: 'fileCount' as LanguageGroupSortBy, direction: 'descending' as LanguageGroupSortDirection }
        ];

        const picked = await vscode.window.showQuickPick(options, {
            placeHolder: 'Select primary sorting for language groups',
            title: 'Language Groups Primary Sorting'
        });

        if (picked) {
            // Check if the new primary conflicts with current secondary
            const newPrimarySortBy = picked.sortBy;
            const currentSecondarySortBy = currentConfig.languageGroupSecondarySortBy;

            // If secondary uses the same type as the new primary, reset secondary to None
            if (currentSecondarySortBy && currentSecondarySortBy === newPrimarySortBy) {
                logger.debug('Primary conflicts with secondary, resetting secondary to None');
                await setting.updateLanguageGroupSecondarySorting(undefined, undefined);
                void vscode.window.showInformationMessage(`Secondary sorting reset to None to avoid conflict with primary sorting`);
            }

            await setting.updateLanguageGroupPrimarySorting(picked.sortBy, picked.direction);
            refreshCallback();
            void vscode.window.showInformationMessage(`Language groups primary sorting changed to: ${picked.label}`);
        }
    }

    /**
     * Show picker for language group secondary sorting
     */
    private static async selectLanguageGroupSecondarySorting(
        context: vscode.ExtensionContext,
        setting: FilesByLanguageSortingSetting,
        refreshCallback: () => void
    ): Promise<void> {
        logger.debug('Showing language group secondary sorting picker');

        // Get current configuration to determine what's available for secondary
        const storage = AnalysisConfigurationStorage.getInstance(context);
        const currentConfig = await storage.getFilesByLanguageSorting();
        const primarySortBy = currentConfig.languageGroupSortBy;

        // Build options - only show the option NOT selected in primary, plus None
        type OptionType = { label: string; sortBy?: LanguageGroupSortBy; direction?: LanguageGroupSortDirection };
        const options: OptionType[] = [{ label: 'None', sortBy: undefined, direction: undefined }];
        
        if (primarySortBy === 'alphabetical') {
            // Primary is alphabetical, so secondary can be fileCount
            options.push(
                { label: 'File Count Ascending', sortBy: 'fileCount', direction: 'ascending' },
                { label: 'File Count Descending', sortBy: 'fileCount', direction: 'descending' }
            );
        } else if (primarySortBy === 'fileCount') {
            // Primary is fileCount, so secondary can be alphabetical
            options.push(
                { label: 'Alphabetical Ascending', sortBy: 'alphabetical', direction: 'ascending' },
                { label: 'Alphabetical Descending', sortBy: 'alphabetical', direction: 'descending' }
            );
        }

        const picked = await vscode.window.showQuickPick(options, {
            placeHolder: 'Select secondary sorting for language groups (optional)',
            title: 'Language Groups Secondary Sorting'
        });

        if (picked) {
            await setting.updateLanguageGroupSecondarySorting(picked.sortBy, picked.direction);
            refreshCallback();
            const message = picked.sortBy ? 
                `Language groups secondary sorting changed to: ${picked.label}` :
                'Language groups secondary sorting disabled';
            void vscode.window.showInformationMessage(message);
        }
    }

    /**
     * Show picker for files sorting
     */
    private static async selectFilesSorting(
        setting: FilesByLanguageSortingSetting,
        refreshCallback: () => void
    ): Promise<void> {
        logger.debug('Showing files sorting picker');

        const options = [
            { label: 'Alphabetical Ascending', sortBy: 'alphabetical' as FilesSortBy, direction: 'ascending' as FilesSortDirection },
            { label: 'Alphabetical Descending', sortBy: 'alphabetical' as FilesSortBy, direction: 'descending' as FilesSortDirection },
            { label: 'Last Modified Ascending (Oldest First)', sortBy: 'lastModified' as FilesSortBy, direction: 'ascending' as FilesSortDirection },
            { label: 'Last Modified Descending (Newest First)', sortBy: 'lastModified' as FilesSortBy, direction: 'descending' as FilesSortDirection }
        ];

        const picked = await vscode.window.showQuickPick(options, {
            placeHolder: 'Select sorting for files within language groups',
            title: 'Files Sorting'
        });

        if (picked) {
            await setting.updateFilesSorting(picked.sortBy, picked.direction);
            refreshCallback();
            void vscode.window.showInformationMessage(`Files sorting changed to: ${picked.label}`);
        }
    }
}

