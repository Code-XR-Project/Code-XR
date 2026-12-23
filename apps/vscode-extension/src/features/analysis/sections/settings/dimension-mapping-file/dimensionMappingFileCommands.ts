/**
 * Dimension Mapping File Commands
 * Commands specific to the Dimension Mapping (File) setting.
 */

import * as vscode from 'vscode';
import { DimensionMappingFileSetting } from './dimensionMappingFile';
import type { ExtensionCommandRegistration } from '../../../../../platform/commands/commandRegistry';
import { getLogger } from '../../../../../platform/logging/sink';

const logger = getLogger('DIMENSION_MAPPING_FILE_COMMANDS');

export class DimensionMappingFileCommands {
    constructor(private readonly dimensionMappingSetting: DimensionMappingFileSetting) {}

    static getCommandRegistrations(
        context: vscode.ExtensionContext,
        dimensionMappingSetting: DimensionMappingFileSetting,
        refreshCallback: () => void,
    ): ExtensionCommandRegistration[] {
        void context;
        const commands = new DimensionMappingFileCommands(dimensionMappingSetting);

        return [
            {
                id: 'codeXR.analysis.selectDimensionMappingFile',
                module: 'ANALYSIS',
                handler: async (dimensionName: string) => {
                    await commands.selectDimensionMapping(dimensionName);
                    refreshCallback();
                },
                description: 'Select dimension mapping for a specific chart dimension',
            },
        ];
    }

    private async selectDimensionMapping(dimensionName: string): Promise<void> {
        try {
            await this.dimensionMappingSetting.showDimensionMappingSelection(dimensionName);
        } catch (error) {
            logger.error('Error selecting dimension mapping:', error);
            void vscode.window.showErrorMessage(`Failed to select dimension mapping: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}
