import {
  constants, createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  privateDecrypt, publicEncrypt, randomBytes,
} from 'node:crypto'

// Format v1 has fixed RSA-3072 and AES-256-GCM sizes. Only the public recipient
// fingerprint and encrypted bytes are retained with the version marker.
const magic = Buffer.from('OVELLE-ORGBACKUP\x01', 'ascii')
const fingerprintBytes = 32
const nonceBytes = 12
const wrappedBytes = 384
const tagBytes = 16
const headerBytes = magic.length + fingerprintBytes + nonceBytes + wrappedBytes
export const backupOverhead = headerBytes + tagBytes
const oaep = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }

function recipientKey(pem, type) {
  const label = type === 'public' ? 'PUBLIC KEY' : 'PRIVATE KEY'
  const text = pem.toString('utf8')
  if (!text.startsWith(`-----BEGIN ${label}-----\n`) || !text.trimEnd().endsWith(`-----END ${label}-----`)) {
    throw new Error('Backup requires a separate PEM recovery recipient key of the expected type.')
  }
  const key = type === 'public' ? createPublicKey(pem) : createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails?.modulusLength !== 3072) {
    throw new Error('Backup requires a 3072-bit RSA recovery recipient.')
  }
  return key
}

function fingerprint(key) {
  const publicKey = key.type === 'public' ? key : createPublicKey(key)
  return createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest()
}

export function recoveryRecipientSpkiFingerprint(publicPem) {
  return fingerprint(recipientKey(publicPem, 'public')).toString('hex')
}

/** The writer needs only the recipient's public key. The private key stays with recovery. */
export function sealOrganizationBackup(plaintext, publicPem) {
  const recipient = recipientKey(publicPem, 'public')
  const key = randomBytes(32)
  try {
    const nonce = randomBytes(nonceBytes)
    const wrapped = publicEncrypt({ key: recipient, ...oaep }, key)
    const header = Buffer.concat([magic, fingerprint(recipient), nonce, wrapped])
    const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(header)
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
    return Buffer.concat([header, cipher.getAuthTag(), ciphertext])
  } finally {
    key.fill(0)
  }
}

/** Authenticate the whole header and ciphertext before returning any plaintext. */
export function openOrganizationBackup(sealed, privatePem) {
  if (sealed.length <= backupOverhead || !sealed.subarray(0, magic.length).equals(magic)) {
    throw new Error('Invalid encrypted Ovelle backup format.')
  }
  const recipient = recipientKey(privatePem, 'private')
  const header = sealed.subarray(0, headerBytes)
  const fingerprintEnd = magic.length + fingerprintBytes
  if (!header.subarray(magic.length, fingerprintEnd).equals(fingerprint(recipient))) {
    throw new Error('Backup was encrypted for a different recovery recipient.')
  }
  let key
  try {
    const nonce = header.subarray(fingerprintEnd, fingerprintEnd + nonceBytes)
    const wrapped = header.subarray(fingerprintEnd + nonceBytes)
    key = privateDecrypt({ key: recipient, ...oaep }, wrapped)
    const decipher = createDecipheriv('aes-256-gcm', key, nonce).setAAD(header)
    decipher.setAuthTag(sealed.subarray(headerBytes, backupOverhead))
    return Buffer.concat([decipher.update(sealed.subarray(backupOverhead)), decipher.final()])
  } catch {
    throw new Error('Encrypted backup authentication failed.')
  } finally {
    key?.fill(0)
  }
}
