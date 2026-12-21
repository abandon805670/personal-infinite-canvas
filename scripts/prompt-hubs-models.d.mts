export const promptHubsEndpoint: string
export const promptHubsModels: readonly string[]
export function promptHubsModelId(url: URL, id: string): string | undefined
export function promptHubsBatchLimit(model: string): number
