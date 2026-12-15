export function isWhitelistedApiPath(reqPath: string, whitelistURLs: readonly string[]): boolean {
    if (reqPath === '/api/v1/mcp') return true
    return whitelistURLs.some((url) => reqPath.startsWith(url))
}
