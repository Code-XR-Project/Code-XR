import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { X509Certificate, createPrivateKey } from 'crypto';
import { replaceFile } from '../common/replaceFile';
import { KeyedSerialQueue } from '../common/serialTasks';
import type { GlobalStorageContext } from '../host/hostPaths';
import { generate as generateSelfSigned } from 'selfsigned';

export interface GeneratedHttpsCertificatePaths {
    certPath: string;
    keyPath: string;
    metadataPath: string;
}

export interface GeneratedHttpsCertificateMetadata {
    version: number;
    generatedAt: string;
    expiresAt: string;
    fingerprint: string;
    sanDnsNames: string[];
    sanIpAddresses: string[];
}

type CertificateStorageContext = GlobalStorageContext;

const CERTIFICATE_METADATA_VERSION = 1;
const CERTIFICATE_DIRECTORY_NAME = 'server-certs';
const CERTIFICATE_FILENAME = 'codexr-default-cert.pem';
const KEY_FILENAME = 'codexr-default-key.pem';
const METADATA_FILENAME = 'metadata.json';
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const CERTIFICATE_VALIDITY_DAYS = 365;

/** The certificate and its key are two files: one caller at a time looks at them or makes them (#1313). */
const pairs = new KeyedSerialQueue<string>();
/** Another process (the IDE, the Agent Kit) may write its own pair at the same time; then it is looked at again. */
const PAIR_ATTEMPTS = 3;

export class GeneratedHttpsCertificateManager {
    constructor(private readonly context: CertificateStorageContext) {}

    public async ensureDefaultCertificatePair(): Promise<GeneratedHttpsCertificatePaths> {
        const paths = this.getDefaultCertificatePaths();
        return pairs.run(paths.certPath, async () => {
            for (let attempt = 0; attempt < PAIR_ATTEMPTS && !(await this.hasReusableCertificatePair(paths)); attempt += 1) {
                await this.generateCertificatePair(paths);
            }
            return paths;
        });
    }

    public getDefaultCertificatePaths(): GeneratedHttpsCertificatePaths {
        const certificateDirectory = path.join(this.context.globalStorageUri.fsPath, CERTIFICATE_DIRECTORY_NAME);
        return {
            certPath: path.join(certificateDirectory, CERTIFICATE_FILENAME),
            keyPath: path.join(certificateDirectory, KEY_FILENAME),
            metadataPath: path.join(certificateDirectory, METADATA_FILENAME),
        };
    }

    private async hasReusableCertificatePair(paths: GeneratedHttpsCertificatePaths): Promise<boolean> {
        if (!fs.existsSync(paths.certPath) || !fs.existsSync(paths.keyPath)) {
            return false;
        }

        try {
            const certPem = await fs.promises.readFile(paths.certPath, 'utf8');
            const keyPem = await fs.promises.readFile(paths.keyPath, 'utf8');

            if (!this.isValidCertificatePem(certPem) || !this.isValidPrivateKeyPem(keyPem)) {
                return false;
            }

            const certificate = new X509Certificate(certPem);
            if (!certificate.checkPrivateKey(createPrivateKey(keyPem))) {
                return false;
            }
            const expiresAt = new Date(certificate.validTo);
            if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
                return false;
            }

            if (!fs.existsSync(paths.metadataPath)) {
                await this.writeMetadata(
                    paths.metadataPath,
                    this.buildMetadata(certificate, this.getDefaultDnsNames(), this.getDefaultIpAddresses()),
                );
            }

            return true;
        } catch {
            return false;
        }
    }

    private async generateCertificatePair(paths: GeneratedHttpsCertificatePaths): Promise<void> {
        const sanDnsNames = this.getDefaultDnsNames();
        const sanIpAddresses = this.getDefaultIpAddresses();
        const notBeforeDate = new Date();
        const notAfterDate = new Date(notBeforeDate.getTime() + CERTIFICATE_VALIDITY_DAYS * ONE_DAY_MS);

        const generated = await generateSelfSigned(
            [
                { name: 'commonName', value: 'localhost' },
            ],
            {
                algorithm: 'sha256',
                keySize: 2048,
                notBeforeDate,
                notAfterDate,
                extensions: [
                    {
                        name: 'basicConstraints',
                        cA: false,
                    },
                    {
                        name: 'keyUsage',
                        digitalSignature: true,
                        keyEncipherment: true,
                    },
                    {
                        name: 'extKeyUsage',
                        serverAuth: true,
                        clientAuth: false,
                    },
                    {
                        name: 'subjectAltName',
                        altNames: [
                            ...sanDnsNames.map((value) => ({ type: 2 as const, value })),
                            ...sanIpAddresses.map((ip) => ({ type: 7 as const, ip })),
                        ],
                    },
                ],
            },
        );

        await replaceFile(paths.keyPath, generated.private, { mode: 0o600 });
        await replaceFile(paths.certPath, generated.cert, { mode: 0o644 });

        const certificate = new X509Certificate(generated.cert);
        await this.writeMetadata(paths.metadataPath, this.buildMetadata(certificate, sanDnsNames, sanIpAddresses));
    }

    private getDefaultDnsNames(): string[] {
        return ['localhost'];
    }

    private getDefaultIpAddresses(): string[] {
        const addresses = new Set<string>(['127.0.0.1', '::1']);
        const interfaces = os.networkInterfaces();

        for (const interfaceDetails of Object.values(interfaces)) {
            if (!interfaceDetails) {
                continue;
            }

            for (const iface of interfaceDetails) {
                if (iface.family === 'IPv4' && !iface.internal) {
                    addresses.add(iface.address);
                }
            }
        }

        return Array.from(addresses);
    }

    private buildMetadata(
        certificate: X509Certificate,
        sanDnsNames: string[],
        sanIpAddresses: string[],
    ): GeneratedHttpsCertificateMetadata {
        return {
            version: CERTIFICATE_METADATA_VERSION,
            generatedAt: new Date().toISOString(),
            expiresAt: new Date(certificate.validTo).toISOString(),
            fingerprint: certificate.fingerprint256,
            sanDnsNames,
            sanIpAddresses,
        };
    }

    private async writeMetadata(metadataPath: string, metadata: GeneratedHttpsCertificateMetadata): Promise<void> {
        await replaceFile(metadataPath, JSON.stringify(metadata, null, 2));
    }

    private isValidCertificatePem(certPem: string): boolean {
        return certPem.includes('BEGIN CERTIFICATE');
    }

    private isValidPrivateKeyPem(keyPem: string): boolean {
        return [
            'BEGIN PRIVATE KEY',
            'BEGIN RSA PRIVATE KEY',
            'BEGIN EC PRIVATE KEY',
        ].some((marker) => keyPem.includes(marker));
    }
}

