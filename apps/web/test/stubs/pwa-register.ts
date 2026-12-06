/** Stand-in for the plugin's virtual module; the PWA test mocks it. */
export const registerSW = (): (() => Promise<void>) => async () => undefined
