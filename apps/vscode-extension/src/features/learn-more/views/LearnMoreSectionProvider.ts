/**
 * Learn More Section Provider
 * Manages the Learn More section for CodeXR tutorials and documentation
 */

import * as vscode from 'vscode';
import { BaseSectionProvider } from '../../../platform/tree/baseInterfaces';
import { LearnMoreModularTreeItem, LearnMoreModularItemFactory } from './learnMoreItems';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('LEARN_MORE');

/**
 * Learn More section provider - provides access to CodeXR learning resources
 */
export class LearnMoreSectionProvider extends BaseSectionProvider<LearnMoreModularTreeItem> {
    constructor(context: vscode.ExtensionContext) {
        super(context);
        logger.debug('Initializing Learn More section provider');
    }

    async getChildren(element?: LearnMoreModularTreeItem): Promise<LearnMoreModularTreeItem[]> {
        if (!element) {
            logger.debug('Loading learn more section children');
            return LearnMoreModularItemFactory.createLearnMoreItems(this.context);
        }
        return [];
    }
}
