import { signAsync } from '@electron/osx-sign'

const [app, identity, keychain] = process.argv.slice(2)
if (process.platform !== 'darwin' || process.argv.length !== 5 || !app || !identity || !keychain) {
  throw new Error('Expected an Electron app, Developer ID identity and temporary keychain on macOS')
}
await signAsync({
  app, identity, keychain,
  platform: 'darwin',
  type: 'distribution',
  hardenedRuntime: true,
  preAutoEntitlements: false,
  preEmbedProvisioningProfile: false,
})
