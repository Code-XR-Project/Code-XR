import * as vscode from 'vscode';
import * as fs from 'fs';
import { VisualizeDataStateManager } from './visualizeDataState';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('VISUALIZE_DATA_MODEL');

/**
 * Visualize Data Model
 * Handles state management and validation for visualize data functionality
 */
export class VisualizeDataModel {
    
    /**
     * Validate that a file path still exists
     */
    public static validateFilePath(filePath: string): boolean {
        try {
            return fs.existsSync(filePath);
        } catch (error) {
            logger.warn('VISUALIZE-STATE: Error checking file existence:', error);
            return false;
        }
    }
    
    /**
     * Validate the current state and clean up invalid entries
     */
    public static validateAndCleanState(context: vscode.ExtensionContext): void {
        logger.debug('VISUALIZE-STATE: Validating and cleaning current state');
        
        if (!VisualizeDataStateManager.hasInstance()) {
            logger.debug('VISUALIZE-STATE: No state manager instance to validate');
            return;
        }
        
        const stateManager = VisualizeDataStateManager.getInstance(context);
        const state = stateManager.getState();
        let needsUpdate = false;
        
        // Check if selected JSON file still exists
        if (state.selectedJsonPath) {
            if (!this.validateFilePath(state.selectedJsonPath)) {
                logger.debug('VISUALIZE-STATE: Selected JSON file no longer exists, clearing:', state.selectedJsonPath);
                stateManager.updateSelectedJson('', '');
                needsUpdate = true;
            } else {
                logger.debug('VISUALIZE-STATE: Selected JSON file is valid:', state.selectedJsonPath);
            }
        }
        
        // If state was modified, trigger refresh
        if (needsUpdate) {
            logger.debug('VISUALIZE-STATE: State was cleaned, triggering UI refresh');
            void vscode.commands.executeCommand('codexr.servers.refresh');
        } else {
            logger.debug('VISUALIZE-STATE: State validation complete, no changes needed');
        }
    }
}
