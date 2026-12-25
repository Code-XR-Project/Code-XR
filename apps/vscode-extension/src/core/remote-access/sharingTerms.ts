/**
 * What the person is told before the scene opens to other networks, and
 * before its guests read the AI chat (#1166, #1219). One text for every host:
 * `core/server/remote/guestView.ts` holds the guests to it, so change both or
 * neither. `ai` is how the host calls the agent: "Claude" in Claude Code,
 * "your AI agent" where it can be another.
 */

/** What a guest from another network sees, does not see, and can do. */
export function guestTerms(ai: string, chat: string): string[] {
    return [
        `They see: this project's name, its files and functions with their paths and measurements, its dependencies, its Git history (commit messages and authors), which files ${ai} reads and changes, and any screen you share in the scene.`,
        `They do not see: the code, the text of ${chat}, the commands ${ai} runs, or where the project is on this computer.`,
        `They can move around, change which analysis everybody sees and start comparisons, and share their own screen. They cannot talk to ${ai}, or open or change a file.`,
    ];
}

/** A DOM visualization is made of the page itself, so its guests get the page (#1478). */
export function domGuestTerms(ai: string, chat: string): string[] {
    return [
        'They see: the HTML page you visualize, and they receive its whole source, with its scripts, comments and hidden fields. What you change in it reaches them too.',
        `They do not see: the other files of the project, the text of ${chat}, the commands ${ai} runs, or where the project is on this computer.`,
        `They can move around and share their own screen. They cannot talk to ${ai}, or open or change a file.`,
    ];
}

/** A server that is not an analysis (Start Local Server, a chart of the person's own data) serves its folder (#1485). */
export function folderGuestTerms(ai: string): string[] {
    return [
        'They see: the page of this server, and they can get any file of its folder and subfolders, except those whose name starts with a dot.',
        `They cannot change a file or talk to ${ai}.`,
    ];
}

/** What letting the guests read the chat gives them. */
export function guestChatTerms(ai: string, chat: string): string {
    return `They will see your prompts, the commands ${ai} runs, the titles of its steps and sub-agents, and the names of your MCP servers: those of ${chat} so far, and what comes next.`;
}

export const HOW_GUESTS_ENTER = 'Cloudflare gives it a temporary public link. To enter, each person needs the link and a code that only you see.';
