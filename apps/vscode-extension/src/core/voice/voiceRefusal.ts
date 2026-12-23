/** Why a chat did not take what was said to it, in the languages the scene speaks (#1224). */
export class VoiceRefusal extends Error {
    readonly es: string;

    constructor(en: string, es: string) {
        super(en);
        this.name = 'VoiceRefusal';
        this.es = es;
    }
}

/** What the scene is told, in the language of the sentence. A reason that only the agent knows is quoted as it came. */
export function refusalText(error: unknown, lang: string): string {
    const reason = error instanceof Error ? error.message : String(error);
    if (lang !== 'es') {
        return `The chat did not take it: ${reason}`;
    }
    return `El chat no lo ha recibido: ${error instanceof VoiceRefusal ? error.es : reason}`;
}
