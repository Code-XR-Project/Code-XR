import * as http from 'http';
import * as path from 'path';
import * as fs from 'fs';
import { promisify } from 'util';
import { isSameOrInside } from '../../common/containment';
import { sendErrorResponse } from './httpRespond';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('SERVER');
const realpath = promisify(fs.realpath.native);

/** The slice of the server configuration static serving depends on. */
export interface StaticAssetOptions {
    staticRoot: string;
    mainFile?: string;
    port: number;
    host?: string;
}

/**
 * Serves the main page and static files from the configured static root, with
 * the traversal guard and the cache policy the server has always applied.
 */
export class StaticAssetServer {
    constructor(private readonly options: StaticAssetOptions) {}

    /**
     * Whether `url` is a file whose name, or a folder's in its path, starts
     * with a dot (`.env`, `.git/config`). A page the person chose is served
     * with its folder, so a visitor must not get those (#1276).
     */
    public async isHiddenFile(url: string): Promise<boolean> {
        const asked = path.join(this.options.staticRoot, decodeURIComponent(new URL(url, 'http://codexr.local').pathname));
        const hidden = (root: string, file: string): boolean =>
            path.relative(root, file).split(/[\\/]/).some((name) => name.startsWith('.') && name !== '..');
        if (hidden(this.options.staticRoot, asked)) {
            return true;
        }
        // Windows also opens `.git` as `GIT~1`. Any other link is followed: pnpm keeps its packages in `.pnpm`.
        if (!/~\d/.test(path.relative(this.options.staticRoot, asked))) {
            return false;
        }
        try {
            return hidden(await realpath(this.options.staticRoot), await realpath(asked));
        } catch {
            return false;
        }
    }

    /**
     * Serve the main CodeXR page
     * @param res - HTTP response
     */
    public async serveMainPage(res: http.ServerResponse, rewriteHtml?: (html: string) => string): Promise<void> {
        let mainPagePath: string;

        if (this.options.mainFile) {
            // If a specific main file is configured, use it
            if (path.isAbsolute(this.options.mainFile)) {
                mainPagePath = this.options.mainFile;
            } else {
                mainPagePath = path.join(this.options.staticRoot, this.options.mainFile);
            }
            logger.debug(() => `Attempting to serve configured main file: ${mainPagePath}`);
            logger.debug(() => `Static root: ${this.options.staticRoot}`);
            logger.debug(() => `Main file: ${this.options.mainFile}`);
        } else {
            // Default to xr-visualization.html
            mainPagePath = path.join(this.options.staticRoot, 'xr', 'xr-visualization.html');
            logger.debug(() => `Serving default main file: ${mainPagePath}`);
        }

        // Check if file exists and serve it
        if (fs.existsSync(mainPagePath)) {
            logger.debug(() => `Successfully found main file, serving: ${mainPagePath}`);
            await this.serveFile(res, mainPagePath, 'text/html', rewriteHtml);
        } else {
            logger.error(`Main file not found: ${mainPagePath}`);
            logger.error(`Current working directory: ${process.cwd()}`);
            logger.error(`Static root exists: ${fs.existsSync(this.options.staticRoot)}`);
            try {
                const files = fs.readdirSync(this.options.staticRoot);
                logger.error(`Files in static root: ${files.join(', ')}`);
            } catch (e) {
                logger.error(`Cannot read static root directory: ${e}`);
            }

            // Fallback to a basic HTML page
            logger.warn(`Serving fallback HTML instead of selected file`);
            const fallbackHtml = this.generateFallbackHtml();
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end(fallbackHtml);
        }
    }

    /**
     * Serve static files
     * @param _req - HTTP request (unused)
     * @param res - HTTP response
     * @param url - Request URL
     * @param rewriteHtml - Optional rewrite of an HTML page's text (local scene libraries)
     */
    public async serveStaticFile(
        _req: http.IncomingMessage,
        res: http.ServerResponse,
        url: string,
        rewriteHtml?: (html: string) => string
    ): Promise<void> {
        // Parse URL to extract pathname without query string (WHATWG parser:
        // the legacy url.parse() emits DEP0169 in the extension host).
        const pathname = decodeURIComponent(new URL(url, 'http://codexr.local').pathname) || '/';

        const filePath = path.join(this.options.staticRoot, pathname);
        const normalizedPath = path.normalize(filePath);

        logger.debug(() => `SERVER_DEBUG: Request for static file: ${url}`);
        logger.debug(() => `SERVER_DEBUG: Parsed pathname: ${pathname}`);
        logger.debug(() => `SERVER_DEBUG: Static root: ${this.options.staticRoot}`);
        logger.debug(() => `SERVER_DEBUG: Full file path: ${normalizedPath}`);

        // Security check: ensure the file is within the static root
        if (!isSameOrInside(path.resolve(this.options.staticRoot), path.resolve(normalizedPath))) {
            logger.debug(`SERVER_DEBUG: Access denied - path outside static root`);
            sendErrorResponse(res, 403, 'Access denied');
            return;
        }

        if (fs.existsSync(normalizedPath) && fs.statSync(normalizedPath).isFile()) {
            logger.debug(() => `SERVER_DEBUG: Serving file: ${normalizedPath}`);
            await this.serveFile(res, normalizedPath, undefined, rewriteHtml);
        } else {
            logger.debug(() => `SERVER_DEBUG: File not found: ${normalizedPath}`);
            sendErrorResponse(res, 404, 'File not found');
        }
    }

    /**
     * Serve a file
     * @param res - HTTP response
     * @param filePath - Path to the file
     * @param contentType - Content type (optional, will be detected)
     * @param rewriteHtml - Optional rewrite of the text of an HTML file
     */
    public async serveFile(
        res: http.ServerResponse,
        filePath: string,
        contentType?: string,
        rewriteHtml?: (html: string) => string
    ): Promise<void> {
        try {
            const raw = await fs.promises.readFile(filePath);
            const detectedContentType = contentType || this.getContentType(filePath);
            const content = rewriteHtml && detectedContentType.startsWith('text/html')
                ? Buffer.from(rewriteHtml(raw.toString('utf8')), 'utf8')
                : raw;
            const headers: Record<string, string> = { 'Content-Type': detectedContentType };
            if (/\.(html|js|mjs|json|map)$/i.test(filePath)) {
                headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0';
                headers.Pragma = 'no-cache';
                headers.Expires = '0';
            }

            res.writeHead(200, headers);
            res.end(content);
        } catch (error) {
            logger.error('Error serving file:', error);
            sendErrorResponse(res, 500, 'Error reading file');
        }
    }

    /**
     * Get content type based on file extension
     * @param filePath - Path to the file
     * @returns string - Content type
     */
    private getContentType(filePath: string): string {
        const ext = path.extname(filePath).toLowerCase();

        const contentTypes: Record<string, string> = {
            '.html': 'text/html',
            '.css': 'text/css',
            '.js': 'application/javascript',
            '.json': 'application/json',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.gif': 'image/gif',
            '.svg': 'image/svg+xml',
            '.ico': 'image/x-icon',
            '.txt': 'text/plain'
        };

        return contentTypes[ext] || 'application/octet-stream';
    }

    /**
     * Generate fallback HTML when main file is not found
     * @returns string - HTML content
     */
    private generateFallbackHtml(): string {
        return `<!DOCTYPE html>
<html>
<head>
    <title>Code-XR Server - File Not Found</title>
    <style>
        body { font-family: Arial; max-width: 800px; margin: 0 auto; padding: 20px; background: #1e1e1e; color: #d4d4d4; }
        .error { background: #dc2626; color: white; padding: 15px; margin: 20px 0; }
        .info { background: #374151; padding: 15px; margin: 10px 0; }
    </style>
</head>
<body>
    <h1>Code-XR Server - File Not Found</h1>
    <div class="error">
        <h3>Selected HTML File Not Found</h3>
        <p>The HTML file you selected could not be located.</p>
        <p><strong>Attempted File:</strong> ${this.options.mainFile ? path.basename(this.options.mainFile) : 'Not specified'}</p>
        <p>The log of Code-XR has the whole path.</p>
    </div>
    <div class="info">
        <h3>Server Information</h3>
        <p><strong>Port:</strong> ${this.options.port}</p>
        <p><strong>Host:</strong> ${this.options.host}</p>
    </div>
    <div class="info">
        <h3>Troubleshooting</h3>
        <p>1. Check that the file still exists</p>
        <p>2. Verify file permissions</p>
        <p>3. Try restarting the server</p>
    </div>
</body>
</html>`;
    }
}
