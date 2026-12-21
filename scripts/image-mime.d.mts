export function detectImageMime(bytes: Uint8Array): string | undefined
export function safeImageMime(bytes: Uint8Array): string | undefined
export function identifyImageBlob(blob: Blob): Promise<Blob | undefined>
