import * as path from 'path';
import * as fs from 'fs';
import { getLogger } from '../../../platform/logging/sink';
import type { CoreContext } from '../../host/hostPaths';

const logger = getLogger('SAVE_FILES');

/**
 * Saves the files of an analysis page in the workspace storage, in a folder of
 * its own that it creates, and returns the path of that folder.
 */
export class SaveFiles {

    constructor() {
        logger.debug('Initializing SaveFiles utility...');
    }

    /**
     * Saves files in the workspace storage
     *
     * @param files - File name to file content
     * @param folderName - Name of the base folder (fileAnalysis/directoryAnalysis)
     * @param analysisType - Name of the subfolder of this analysis
     * @param context - Gives the storage and the extension resources
     * @returns The full path of the folder with the saved files
     */
    public async saveFilesToStorage(
        files: Map<string, string>,
        folderName: string,
        analysisType: string,
        context: CoreContext
    ): Promise<string> {
        
        logger.debug(() => `Saving ${files.size} files to workspace storage...`);
        logger.debug(() => `Folder name: ${folderName}`);
        logger.debug(() => `Analysis type: ${analysisType}`);
        
        try {
            const storageUri = context.storageUri;
            if (!storageUri) {
                throw new Error('Workspace storage URI is not available');
            }
            
            // storage/folderName/analysisType/
            const storagePath = path.join(storageUri.fsPath, folderName, analysisType);
            logger.debug(() => `Storage path: ${storagePath}`);
            
            await this.ensureDirectoryExists(storagePath);
            
            const savedFiles: string[] = [];
            for (const [fileName, content] of files) {
                const filePath = path.join(storagePath, fileName);
                await this.ensureDirectoryExists(path.dirname(filePath));
                
                logger.debug(() => `Saving ${fileName}...`);
                await fs.promises.writeFile(filePath, content, 'utf8');
                savedFiles.push(fileName);
                logger.debug(() => `Saved ${fileName} (${content.length} chars)`);
            }
            
            // Always copy favicon.ico from resources directory
            await this.copyFavicon(storagePath, context);
            savedFiles.push('favicon.ico');
            
            logger.debug(() => `Successfully saved ${savedFiles.length} files to: ${storagePath}`);
            logger.debug(() => `Files saved: ${savedFiles.join(', ')}`);
            
            return storagePath;
            
        } catch (error) {
            logger.error(`Error saving files to storage:`, error);
            throw error;
        }
    }

    /**
     * Creates the directory when it does not exist
     */
    private async ensureDirectoryExists(dirPath: string): Promise<void> {
        try {
            logger.debug(() => `Checking directory: ${dirPath}`);
            
            const exists = fs.existsSync(dirPath);
            if (exists) {
                logger.debug(() => `Directory already exists: ${dirPath}`);
                return;
            }
            
            logger.debug(() => `Creating directory: ${dirPath}`);
            await fs.promises.mkdir(dirPath, { recursive: true });
            logger.debug(() => `Directory created successfully: ${dirPath}`);
            
        } catch (error) {
            logger.error(`Error creating directory ${dirPath}:`, error);
            throw error;
        }
    }

    /**
     * Copies the extension icon into the folder as favicon.ico
     */
    private async copyFavicon(storagePath: string, context: CoreContext): Promise<void> {
        try {
            const extensionPath = context.extensionPath;
            
            // The pages link ./favicon.ico, and the extension icon is that
            // favicon: the PNG is copied under the .ico name (browsers sniff
            // the bytes; the static server types it image/x-icon by name).
            const faviconSourcePath = path.join(extensionPath, 'resources', 'icon.png');
            const faviconDestPath = path.join(storagePath, 'favicon.ico');
            
            logger.debug(() => `Copying favicon from extension resources: ${faviconSourcePath}`);
            logger.debug(() => `Copying favicon to: ${faviconDestPath}`);
            
            if (!fs.existsSync(faviconSourcePath)) {
                logger.warn(`Favicon not found at: ${faviconSourcePath}`);
                return;
            }
            
            await fs.promises.copyFile(faviconSourcePath, faviconDestPath);
            logger.debug(`Favicon copied successfully`);
            
        } catch (error) {
            logger.error(`Error copying favicon:`, error);
            // Not thrown: the other files are saved without the icon.
        }
    }
}
