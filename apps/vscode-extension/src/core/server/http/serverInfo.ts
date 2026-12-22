/** What `/api/status` answers. */
export function statusPayload(port: number): Record<string, unknown> {
    return {
        server: 'Code-XR HTTP Server',
        mode: 'HTTP',
        port,
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
    };
}

/** What `/api/config` answers. */
export function configPayload(config: { host?: string; port: number; enableCors?: boolean }): Record<string, unknown> {
    return { mode: 'HTTP', host: config.host, port: config.port, cors: config.enableCors };
}
