/** Text for an HTML page or a quoted attribute. Pure. */
export function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
