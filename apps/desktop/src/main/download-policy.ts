export type DownloadEnvironment = 'development' | 'production'

/** The release channel is fixed at build time, never selected by the renderer. */
export function downloadOrigin(environment: DownloadEnvironment): string {
  if (environment === 'development') return 'https://dev.ovelle.org'
  if (environment === 'production') return 'https://ovelle.org'
  throw new Error('Invalid download environment')
}

/** Only the repository or a package from this build's release channel may open externally. */
export function isAllowedDownloadLink(value: string, environment: DownloadEnvironment): boolean {
  if (value === 'https://github.com/Atripix-Design/ovelle') return true
  const tag = environment === 'production' ? 'prod' : environment === 'development' ? 'dev' : ''
  if (!tag) return false
  const github = new RegExp(`^https://github\\.com/Atripix-Design/ovelle/releases/download/desktop-${tag}-[a-f0-9]{40}/Ovelle-[\\w.-]+-(?:mac-(?:arm64|x64)\\.(?:dmg|zip)|win-x64\\.exe)$`)
  const cdn = environment === 'production' ? 'cdn.ovelle.org' : 'cdn.dev.ovelle.org'
  try {
    const url = new URL(value)
    if (url.username || url.password || url.hash) return false
    if (github.test(value)) return true
    return url.protocol === 'https:' && url.hostname === cdn && !url.port && /^\/releases\/desktop\/Ovelle-[\w.-]+\.(?:dmg|zip|exe)$/.test(url.pathname)
      && (!url.search || /^\?v=[\w.-]+$/.test(url.search))
  } catch { return false }
}
