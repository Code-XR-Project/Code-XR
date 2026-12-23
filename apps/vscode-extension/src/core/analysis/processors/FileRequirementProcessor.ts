import { UnifiedAnalysisSession } from '../session/analysisSession';
import { AnalysisBootstrap, ProcessedRequirements } from './analysisBootstrap';
import { getLogger } from '../../../platform/logging/sink';
import type { CoreContext } from '../../host/hostPaths';

const logger = getLogger('FILE_REQUIREMENT_PROCESSOR');

export class FileRequirementProcessor {
    private analysisBootstrap: AnalysisBootstrap;

    constructor(context: CoreContext) {
        logger.debug('Initializing FileRequirementProcessor...');
        this.analysisBootstrap = new AnalysisBootstrap(context);
        logger.debug('AnalysisBootstrap initialized');
    }

    public async processRequirements(session: UnifiedAnalysisSession, theme?: string): Promise<ProcessedRequirements> {
        logger.debug(() => `Processing requirements for session ${session.id}`);
        logger.debug(() => `Analysis mode: ${session.analysisMode}, Target type: ${session.targetType}`);
        logger.debug(() => `Target path: ${session.targetPath}`);
        logger.debug(() => `Theme: ${theme || 'default'}`);

        try {
            const requirements: ProcessedRequirements = await this.analysisBootstrap.bootstrap(session, theme);

            logger.debug(() => `Requirements processed successfully for session ${session.id}`);
            logger.debug(() => `Total files loaded: ${requirements.loadedFiles.size}`);

            return requirements;
        } catch (error) {
            logger.error(`Error processing requirements for session ${session.id}:`, error);
            throw error;
        }
    }
}
