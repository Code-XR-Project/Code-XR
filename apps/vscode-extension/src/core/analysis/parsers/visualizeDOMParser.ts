import { TemplateHTMLProcessor, HTMLTemplateData } from '../../charts/processing/templateHTMLProcessor';
import { DOM_SCENE_ASSETS, readSceneAssets } from '../scene-assets/sceneAssets';
import { getLogger } from '../../../platform/logging/sink';
import type { CoreContext } from '../../host/hostPaths';

const logger = getLogger('VISUALIZE_DOM_PARSER');

/**
 * VisualizeDOM Parser - Bridge to TemplateHTMLProcessor
 * 
 * This class:
 * - Acts as a bridge between the new engine and the existing templateHTMLProcessor
 * - Processes HTML files for DOM visualization
 * - Returns processed template files ready for visualization
 */
export class VisualizeDOMParser {
    private context: CoreContext;

    constructor(context: CoreContext) {
        logger.debug('Initializing VisualizeDOMParser...');
        this.context = context;
        logger.debug('VisualizeDOMParser initialized successfully');
    }

    /**
     * Process HTML templates for DOM visualization
     * This is essentially a bridge to the templateHTMLProcessor
     * 
     * @param templateData - HTML content and metadata
     * @param theme - Current user theme (optional)
     * @returns Map with fileName -> processed content
     */
    public async processHTMLTemplates(
        templateData: HTMLTemplateData, 
        theme?: string,
        _virtualScreenSessionId?: string,
    ): Promise<Map<string, string>> {
        logger.debug(`Processing HTML templates for DOM visualization`);
        logger.debug(() => `File: ${templateData.fileName}`);
        logger.debug(() => `HTML content length: ${templateData.htmlContent.length}`);
        logger.debug(() => `Theme: ${theme || 'default'}`);

        try {
            // STEP 1: Validate template data
            logger.debug(`Step 1 - Validating template data...`);
            if (!TemplateHTMLProcessor.validateTemplateData(templateData)) {
                logger.error(`Template data validation failed`);
                throw new Error('Invalid template data provided');
            }
            logger.debug(`Template data validation passed`);

            // STEP 2: Call templateHTMLProcessor to get processed HTML and JS
            logger.debug(`Step 2 - Calling TemplateHTMLProcessor...`);
            logger.debug(`Calling with templateData:`, {
                fileName: templateData.fileName,
                filePath: templateData.filePath,
                title: templateData.title,
                htmlContentLength: templateData.htmlContent.length
            });
            
            const processingResult = await TemplateHTMLProcessor.processHTMLTemplate(
                templateData,
                this.context
            );

            // DEBUG: Log detailed information about what templateHTMLProcessor returned
            logger.debug(`TemplateHTMLProcessor returned:`, {
                
                success: processingResult.success,
                hasIndexHtml: !!processingResult.indexHtml,
                hasJsContent: !!processingResult.jsContent,
                indexHtmlLength: processingResult.indexHtml?.length || 0,
                jsContentLength: processingResult.jsContent?.length || 0,
                error: processingResult.error || 'No error'
            });

            if (!processingResult.success) {
                logger.error(`TemplateHTMLProcessor failed:`, processingResult.error);
                throw new Error(`Template processing failed: ${processingResult.error}`);
            }

            if (!processingResult.indexHtml || !processingResult.jsContent) {
                logger.error(`TemplateHTMLProcessor returned incomplete data:`, {
                    hasIndexHtml: !!processingResult.indexHtml,
                    hasJsContent: !!processingResult.jsContent
                });
                throw new Error('TemplateHTMLProcessor returned incomplete data');
            }

            const { indexHtml, jsContent } = processingResult;
            logger.debug(`TemplateHTMLProcessor returned complete data`);
            logger.debug(() => `indexHtml: ${indexHtml.length} chars`);
            logger.debug(() => `jsContent: ${jsContent.length} chars`);

            // STEP 3: Create result Map with the two files from templateHTMLProcessor
            logger.debug(`Step 3 - Creating result Map...`);
            const resultFiles = new Map<string, string>();

            // Add index.html from templateHTMLProcessor
            resultFiles.set('index.html', indexHtml);
            logger.debug(() => `Added index.html (${indexHtml.length} chars)`);

            // Add main.js from templateHTMLProcessor 
            resultFiles.set('main.js', jsContent);
            logger.debug(() => `Added main.js (${jsContent.length} chars)`);
            for (const [fileName, content] of await readSceneAssets(DOM_SCENE_ASSETS, this.context.extensionPath)) {
                resultFiles.set(fileName, content);
                logger.debug(() => `Added ${fileName} (${content.length} chars)`);
            }

            logger.debug(() => `Successfully created Map with ${resultFiles.size} files`);
            return resultFiles;

        } catch (error) {
            logger.error(`Error processing HTML templates:`, error);
            throw error;
        }
    }
}
