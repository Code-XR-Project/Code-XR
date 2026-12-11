/** #708 / #782: declarations of connectorStatus.js (see the module comment there). */

export type AgentAvailability = 'missing' | 'available' | 'ready' | 'needs-login' | 'error';
export type ConnectorHealth = 'connected' | 'attention' | 'idle';
export type ConnectorTone = 'ok' | 'warn' | 'crit' | 'idle' | 'busy';
export type ConnectorFilter = 'all' | 'connected' | 'attention';

/** The word of a status; each host maps it to its own text. */
export type StatusWord =
    | 'ready' | 'signedOut' | 'failed' | 'checking' | 'installed' | 'available' | 'notInstalled' | 'notFound' | 'unavailable'
    | 'connected' | 'keyStored' | 'noKey' | 'noKeyNeeded'
    | 'off' | 'connecting' | 'notConnected';

export interface ConnectorStatus {
    readonly tone: ConnectorTone;
    readonly word: StatusWord;
    readonly health: ConnectorHealth;
}

export interface ConnectorSummary {
    readonly total: number;
    readonly connected: number;
    readonly attention: number;
}

export interface SummaryWords {
    connected(count: number): string;
    attention(count: number): string;
    readonly none: string;
    readonly separator?: string;
}

export const CONNECTOR_FILTERS: readonly ConnectorFilter[];
export const PRESET_MONOGRAMS: Readonly<Record<string, string>>;
export const SERVER_MONOGRAMS: Readonly<Record<string, string>>;
export const PROVIDER_MONOGRAMS: Readonly<Record<string, string>>;

export function monogram(name: string): string;
export function agentStatus(agent: { readonly availability: AgentAvailability; readonly local?: unknown; readonly preset?: string | null | undefined }, checking?: boolean): ConnectorStatus;
export function providerStatus(provider: { readonly hasKey: boolean; readonly requiresKey: boolean; readonly test?: { readonly ok: boolean } | undefined }): ConnectorStatus;
export function mcpStatus(server: { readonly enabled: boolean; readonly status: 'stopped' | 'connecting' | 'ready' | 'error' }): ConnectorStatus;
export function summarize(healths: Iterable<ConnectorHealth>): ConnectorSummary;
export function summaryText(summary: Pick<ConnectorSummary, 'connected' | 'attention'>, words: SummaryWords): string;
export function matchesFilter(health: ConnectorHealth, filter: ConnectorFilter): boolean;
export function parseFilter(value: string | null | undefined): ConnectorFilter;
export function sortByHealth<T>(items: readonly T[], key: (item: T) => { readonly health: ConnectorHealth; readonly name: string }): T[];
