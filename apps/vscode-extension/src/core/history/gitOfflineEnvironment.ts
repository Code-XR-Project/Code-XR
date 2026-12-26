/**
 * The environment every history Git command runs with (S14, EVO-10).
 *
 * In a partial clone (`git clone --filter=blob:none`) Git fetches a missing
 * object from the promisor remote on demand. A comparison, a movie or an
 * export reading old blobs then used the network without the user asking,
 * one object at a time, and could block on a credential prompt. With
 * `GIT_NO_LAZY_FETCH` Git reports the object as missing instead, and
 * `GIT_TERMINAL_PROMPT=0` / `GCM_INTERACTIVE=never` keep any credential
 * helper from waiting for input that will never come.
 *
 * `GIT_NO_LAZY_FETCH` only exists since Git 2.44 (backported to some
 * distribution builds, such as Ubuntu's 2.43). `GIT_ALLOW_PROTOCOL` set to a
 * protocol that does not exist allows no transport at all, so an older Git
 * that ignores the first variable still cannot reach the remote: the lazy
 * fetch fails with the same "could not fetch … from promisor remote" (#105).
 * History commands only read local objects, so nothing legitimate needs one.
 *
 * `LC_ALL=C` keeps Git's messages in English, the language this module
 * recognises them in. `GIT_OPTIONAL_LOCKS=0` keeps `git status` from taking
 * index.lock, which made a commit the user runs at that moment fail.
 * `GIT_LITERAL_PATHSPECS=1`: every path passed to Git is a real path, so a
 * folder called `:(top)x` or `[slug]` is that folder and not a pattern.
 */
export function gitOfflineEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    return {
        ...base,
        GIT_NO_LAZY_FETCH: '1',
        GIT_ALLOW_PROTOCOL: 'codexr-offline',
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
        LC_ALL: 'C',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_LITERAL_PATHSPECS: '1',
    };
}

export const PARTIAL_CLONE_MISSING_MESSAGE =
    'git-object-missing: a file of this revision is not on this computer (partial clone). '
    + 'Code-XR does not download it; run `git fetch` with the objects you need, or use a full clone.';

/** Shown before a comparison when the repository is a partial clone (EVO-10). */
export const PARTIAL_CLONE_NOTICE =
    'This repository is a partial clone: older revisions may be missing files on this computer. '
    + 'Code-XR does not download them, so those revisions cannot be compared. '
    + 'Run `git fetch --refetch` or use a full clone to compare any revision.';

/**
 * True when `git config --get-regexp` output names a promisor remote or the
 * partial-clone extension, the two settings `git clone --filter` writes.
 */
export function isPartialCloneConfig(configOutput: string): boolean {
    return configOutput.split(/\r?\n/).some((line) => {
        const [key, ...rest] = line.trim().split(/\s+/);
        const value = rest.join(' ').toLowerCase();
        if (!key) {
            return false;
        }
        if (/^extensions\.partialclone$/i.test(key)) {
            return value.length > 0;
        }
        return /^remote\..+\.promisor$/i.test(key) && value !== 'false' && value !== '0' && value !== 'no' && value !== 'off';
    });
}

/** True when Git failed because a partial clone lacks the object locally. */
export function isPartialCloneMissingObject(message: string): boolean {
    return /could not fetch [0-9a-f]+ from promisor remote|lazy fetching disabled/i.test(message);
}
