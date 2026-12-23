import { NetworkUtils } from './networkUtils';
import { HttpServer } from './httpServer';
import { HttpsServerBase, HttpsServerBaseConfig } from './httpsServerBase';
import { isCertificateRejectedByClient } from './httpsTlsOptions';
import { getLogger } from '../../platform/logging/sink';

const logger = getLogger('SERVER');

export type HttpsDefaultServerConfig = HttpsServerBaseConfig;

export class HttpsDefaultServer extends HttpsServerBase<HttpsDefaultServerConfig> {
    constructor(config: HttpsDefaultServerConfig) {
        if (!config.extensionContext) {
            throw new Error('SERVER: Extension context is required for generated HTTPS certificates.');
        }

        super(config, (httpConfig) => new HttpServer(httpConfig));

        logger.debug('HTTPS server (generated local certificates) initialized with config:', {
            ...this.config,
            certPath: this.config.certPath ? '***REDACTED***' : undefined,
            keyPath: this.config.keyPath ? '***REDACTED***' : undefined,
        });
    }

    public async start(): Promise<string> {
        this.assertNotRunning();

        await this.ensureGeneratedCertificates();
        await this.validateCertificates();
        await this.resolveListeningPort();

        const loadSslOptions = () => this.loadSslOptions(
            'SSL certificates loaded successfully',
            'SERVER: Failed to load SSL certificates',
        );
        return this.listenWithTls(loadSslOptions, (server, resolve) => {
            server.on('listening', () => {
                const address = this.server?.address();
                const port = this.config.port;

                logger.debug('HTTPS server successfully listening.');
                logger.debug('Address object:', address);
                logger.debug(() => `Config host: "${this.config.host}"`);
                logger.debug(() => `Config port: ${this.config.port}`);
                logger.debug(() => `Generated local certificates loaded from ${this.config.certPath}`);
                logger.debug('NOTE: Using self-signed certificate - browsers may show security warnings');

                this.isRunning = true;
                resolve(NetworkUtils.getLocalhostUrl(port, 'https'));
            });

            server.on('tlsClientError', (err) => {
                if (isCertificateRejectedByClient(err)) {
                    logger.warn('Client rejected self-signed certificate - this is expected behavior');
                    logger.warn('VR solution: open the server URL in a browser first and accept the certificate');
                    logger.warn(`Navigate to https://${this.config.host}:${this.config.port} and proceed manually`);
                } else {
                    logger.warn('TLS client error (non-critical):', err.message);
                }
            });

            logger.debug(() => `About to call server.listen with ${this.config.host}:${this.config.port}`);
            server.listen(this.config.port, this.config.host, () => {
                logger.debug('Listen callback executed successfully');
            });
        });
    }

    public getConfig(): HttpsDefaultServerConfig {
        return { ...this.config };
    }

    private async ensureGeneratedCertificates(): Promise<void> {
        const paths = await this.certificateManager.ensureDefaultCertificatePair();
        this.config.certPath = paths.certPath;
        this.config.keyPath = paths.keyPath;
    }

    private async validateCertificates(): Promise<void> {
        const certPath = this.config.certPath;
        const keyPath = this.config.keyPath;

        if (!certPath || !keyPath) {
            throw new Error('SERVER: Generated local certificate paths are not available.');
        }

        logger.debug('Validating generated local certificates...');
        logger.debug('Certificate path:', certPath);
        logger.debug('Key path:', keyPath);

        await this.assertCertificatePairReadable(certPath, keyPath);
    }
}
