import { MAX_IMAGE_THUMBNAIL_CHARS } from '@codexr/core/agent-prompts/contextMentions';
import { thumbnailSize } from './chatModel.ts';

/** #522: what the composer reads from an image pasted or dropped into it. */

/** A small JPEG/PNG data URL of the image, for its chip and the message in the transcript. */
export async function thumbnailOf(file: Blob): Promise<string> {
    const bitmap = await createImageBitmap(file);
    try {
        const size = thumbnailSize(bitmap.width, bitmap.height);
        const canvas = document.createElement('canvas');
        canvas.width = size.width;
        canvas.height = size.height;
        canvas.getContext('2d')?.drawImage(bitmap, 0, 0, size.width, size.height);
        const url = canvas.toDataURL('image/jpeg', 0.7);
        return url.length <= MAX_IMAGE_THUMBNAIL_CHARS ? url : canvas.toDataURL('image/jpeg', 0.4);
    } finally {
        bitmap.close();
    }
}

/** The bytes of a file, as base64. */
export function base64Of(file: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const url = String(reader.result ?? '');
            resolve(url.slice(url.indexOf(',') + 1));
        };
        reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
        reader.readAsDataURL(file);
    });
}
