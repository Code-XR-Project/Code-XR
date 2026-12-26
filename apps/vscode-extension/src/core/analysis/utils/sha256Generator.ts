/**
 * SHA256 Generator Utility
 * Generates SHA256 hash for files to track changes and ensure integrity
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('SHA256_GENERATOR');

export class SHA256Generator {
    
    /**
     * Generate SHA256 hash from file path
     */
    static async generateFileHash(filePath: string): Promise<string> {
        try {
            const fileBuffer = await fs.promises.readFile(filePath);
            const hash = crypto.createHash('sha256');
            hash.update(fileBuffer);
            return hash.digest('hex');
        } catch (error) {
            logger.error(`Error generating hash for file ${filePath}:`, error);
            throw new Error(`Failed to generate SHA256 hash: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}
