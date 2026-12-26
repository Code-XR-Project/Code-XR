/** The two languages Code-XR speaks. The words themselves stay where they are used; this only says which of the two. Pure. */

export type Lang = 'en' | 'es';

/** Spanish for any Spanish tag ("es", "es-419", "es_ES", an Accept-Language that starts with one), else English. */
export function langOf(tag: unknown): Lang {
    return typeof tag === 'string' && /^\s*es(?![a-z0-9])/i.test(tag) ? 'es' : 'en';
}
