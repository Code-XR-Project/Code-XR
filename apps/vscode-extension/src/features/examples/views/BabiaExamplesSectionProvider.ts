import * as vscode from 'vscode';
import { BaseSectionProvider } from '../../../platform/tree/baseInterfaces';
import { BabiaExampleTreeItem, BabiaExampleItemFactory } from './babiaExampleItems';
import { BabiaExampleClickHandler } from './handleBabiaExampleClicks';
import { ExampleLauncher } from '../services/exampleLauncher';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('BABIA_EXAMPLES_MODULAR');

/**
 * Babia Examples section provider - manages example loading and launching
 */
export class BabiaExamplesSectionProvider extends BaseSectionProvider<BabiaExampleTreeItem> {
    private clickHandler: BabiaExampleClickHandler;
    private exampleLauncher: ExampleLauncher;

    constructor(context: vscode.ExtensionContext) {
        super(context);
        logger.debug('Initializing Babia Examples section provider');
        this.clickHandler = new BabiaExampleClickHandler(context);
        this.exampleLauncher = new ExampleLauncher(context);
    }

    getSectionName(): string {
        return 'babiaExamples';
    }

    getSectionItem(): BabiaExampleTreeItem {
        return new BabiaExampleTreeItem(
            'BABIA EXAMPLES',
            vscode.TreeItemCollapsibleState.Collapsed,
            'no-examples',
            undefined,
            new vscode.ThemeIcon('library'),
            'Interactive visualization examples',
            undefined,
            'babiaExamplesSection'
        );
    }

    async getChildren(element?: BabiaExampleTreeItem): Promise<BabiaExampleTreeItem[]> {
        if (element) {
            return [];
        }

        logger.debug('Loading Babia examples section children');

        try {
            const examples = await this.exampleLauncher.getExamples();

            // The credits row is always last, and stays reachable even when the
            // scan finds nothing or fails.
            const libraryInfo = BabiaExampleItemFactory.createLibraryInfoItem();

            if (examples.length === 0) {
                logger.debug('No examples found');
                return [BabiaExampleItemFactory.createNoExamplesItem(), libraryInfo];
            }

            logger.debug(() => `Found ${examples.length} examples`);
            const children = BabiaExampleItemFactory.createSortedExampleItems(examples);
            children.push(libraryInfo);
            logger.debug(() => `Returning ${children.length} children for Babia Examples section`);
            return children;

        } catch (error) {
            logger.error('Error loading Babia examples:', error);
            return [
                BabiaExampleItemFactory.createErrorItem(),
                BabiaExampleItemFactory.createLibraryInfoItem(),
            ];
        }
    }

    /** Look at the examples folder again, whatever the cache says, and redraw the section. */
    async rescan(): Promise<void> {
        await this.exampleLauncher.scanExamples();
        this.refresh();
    }

    async handleClick(item: BabiaExampleTreeItem): Promise<void> {
        await this.clickHandler.handleBabiaExampleClick(item);
    }

    async handleContextMenu(action: string, item: BabiaExampleTreeItem): Promise<void> {
        await this.clickHandler.handleContextMenuAction(action, item);
    }
}
