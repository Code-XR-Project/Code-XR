/** #782: declarations of cliAgents.js (see the module comment there). */
import type { AgentAvailability } from './connectorStatus';

export interface CredentialFile {
    /** A variable that moves the vendor's config folder (CODEX_HOME, CLAUDE_CONFIG_DIR). */
    readonly dirEnv?: string;
    /** The folder under the home directory when the variable is not set. */
    readonly dir: string;
    readonly file: string;
}

export interface CliAgentSpec {
    readonly id: 'claude' | 'codex' | 'gemini';
    readonly name: string;
    readonly vendor: string;
    readonly command: string;
    readonly packageName: string;
    readonly installCommand: string;
    readonly loginCommand: string;
    readonly credentialEnv: readonly string[];
    readonly credentialFiles: readonly CredentialFile[];
    readonly keychainPlatforms: readonly string[];
}

export interface DetectOptions {
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly platform: string;
    readonly home: string;
    isExecutable(file: string): Promise<boolean>;
    exists(file: string): Promise<boolean>;
}

export interface CliAgentDetection {
    readonly id: CliAgentSpec['id'];
    readonly availability: Extract<AgentAvailability, 'missing' | 'available' | 'ready' | 'needs-login'>;
    /** Where the command was found on PATH. */
    readonly path: string | null;
    /** What the sign-in was inferred from: a key variable, the credentials file, nothing, or nothing that can be seen. */
    readonly signIn: 'env' | 'file' | 'none' | 'unknown';
    /** The variable's name or the file's path (never its content). */
    readonly evidence?: string;
}

export const CLI_AGENTS: readonly CliAgentSpec[];
export function envValue(env: Readonly<Record<string, string | undefined>>, name: string, platform: string): string | undefined;
export function joinPath(dir: string, name: string, platform: string): string;
export function findOnPath(name: string, env: Readonly<Record<string, string | undefined>>, platform: string, isExecutable: (file: string) => Promise<boolean>): Promise<string | null>;
export function credentialPaths(spec: CliAgentSpec, env: Readonly<Record<string, string | undefined>>, home: string, platform: string): string[];
export function detectCliAgent(spec: CliAgentSpec, options: DetectOptions): Promise<CliAgentDetection>;
export function nextStep(spec: CliAgentSpec, availability: AgentAvailability): { kind: 'install' | 'login'; command: string } | null;
