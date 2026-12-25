export interface CodeXRPythonPackage {
    distribution: string;
    importName: string;
    version: string;
    purpose: string;
    verificationArgs: string[];
}

export const CODEXR_PYTHON_PACKAGES: readonly CodeXRPythonPackage[] = [
    {
        distribution: 'tree-sitter-language-pack',
        importName: 'tree_sitter_language_pack',
        version: '1.8.1',
        purpose: 'structured multi-language dependency parsing',
        // Import only: since 1.x, get_parser() downloads the grammar from GitHub on
        // first use, so checking that way made a network call nobody agreed to
        // (and, offline, failed and triggered a reinstall).
        verificationArgs: ['-c', 'import tree_sitter_language_pack; print("ok")'],
    },
] as const;

export function getPinnedPythonRequirement(pkg: CodeXRPythonPackage): string {
    return `${pkg.distribution}==${pkg.version}`;
}

/** The oldest Python every package above installs on (their `Requires-Python`). */
export const MINIMUM_PYTHON = [3, 10] as const;

/** The same, for the messages of every host: an older Python is not used, so it does not count as found. */
export const NEEDED_PYTHON = `Python ${MINIMUM_PYTHON.join('.')} or newer`;

/** Whether `version` ("3.12.1") can hold the packages; one that cannot be read is let through to pip. */
export function isPythonNewEnough(version: string | null): boolean {
    const parts = /^(\d+)\.(\d+)/.exec(version ?? '');
    if (!parts) {
        return true;
    }
    const [major, minor] = MINIMUM_PYTHON;
    return Number(parts[1]) > major || (Number(parts[1]) === major && Number(parts[2]) >= minor);
}
