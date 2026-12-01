const repo = 'Atripix-Design/ovelle'
const name = 'ovelle-dev-mac-arm64.manifest.json'
const shaPattern = /^[a-f0-9]{40}$/

export function successfulDevelopmentRun(head, runs) {
  return runs.some(run => run.head_sha === head && run.event === 'push' && run.head_branch === 'development' && run.status === 'completed' && run.conclusion === 'success')
}

/** Trust is deliberately conjunctive: branch head, successful delivery, the
 * development release, and then the pinned-key signature must all agree. */
export function releaseAssets(head, runs, release, installed, comparison) {
  if (!shaPattern.test(head) || (installed && !shaPattern.test(installed))) throw Error('Invalid revision')
  if (installed && installed !== head && comparison !== 'ahead') throw Error('Development branch is not a descendant of the installed build')
  if (!successfulDevelopmentRun(head, runs)) throw Error('No completed successful delivery for the current development revision')
  const tag = `desktop-dev-${head}`
  if (!release || release.tag_name !== tag || release.draft !== false || release.prerelease !== true || !Array.isArray(release.assets)) throw Error('Wrong development release')
  const assets = release.assets.filter(asset => asset.name === name && asset.state === 'uploaded' && asset.size > 0 && asset.size <= 4096 && asset.browser_download_url === `https://github.com/${repo}/releases/download/${tag}/${name}`)
  if (assets.length !== 1) throw Error('Missing or ambiguous signed manifest')
  return { tag, manifest: assets[0] }
}

export function packageAsset(release, tag, data) {
  const assets = release.assets.filter(item => item.name === data.asset && item.state === 'uploaded' && item.size === data.size && item.digest === `sha256:${data.digest}` && item.browser_download_url === `https://github.com/${repo}/releases/download/${tag}/${data.asset}`)
  if (assets.length !== 1 || data.size > 1024 ** 3) throw Error('Missing, oversized, or ambiguous development package')
  return assets[0]
}
