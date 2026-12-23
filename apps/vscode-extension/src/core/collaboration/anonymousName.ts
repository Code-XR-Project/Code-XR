export type NameLanguage = 'en' | 'es';

const WORDS: Readonly<Record<NameLanguage, string>> = { en: 'User', es: 'Usuario' };
const NUMBERED = new RegExp(`^(?:${Object.values(WORDS).join('|')}) ?(\\d+)$`, 'i');

/** The language of a person's browser, from its `Accept-Language` header; English when it is not Spanish or says nothing. */
export function nameLanguageOf(acceptLanguage: unknown): NameLanguage {
    return /^\s*es\b/i.test(String(acceptLanguage ?? '')) ? 'es' : 'en';
}

/**
 * #1210: what a person who gave no name is called: User1, User2 (Usuario1,
 * Usuario2 in Spanish), the lowest number nobody of the scene has. Everybody
 * reads the same name, so its word is of the person's own language, and the
 * numbers count for both. One of these per scene: the room and the invitation
 * link share it, so who asks to enter does not get the name of somebody inside.
 */
export class AnonymousNames {
    private readonly holders = new Map<string, () => Iterable<string>>();

    /** `names` tells the names that `holder` has given or keeps for somebody. */
    public hold(holder: string, names: () => Iterable<string>): void {
        this.holders.set(holder, names);
    }

    public next(language: NameLanguage = 'en'): string {
        const taken = new Set<number>();
        for (const names of this.holders.values()) {
            for (const name of names()) {
                taken.add(Number(NUMBERED.exec(name)?.[1]));
            }
        }
        let number = 1;
        while (taken.has(number)) {
            number += 1;
        }
        return `${WORDS[language]}${number}`;
    }
}
