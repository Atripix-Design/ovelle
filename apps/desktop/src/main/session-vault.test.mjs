import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSessionVault } from './session-vault.ts'
import { createWorkflowService } from './workflow-service.ts'

const key=randomBytes(32)
const storage={
 isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'gnome_libsecret',
 encryptString(text){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);const data=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),data])},
 decryptString(data){const cipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));cipher.setAuthTag(data.subarray(12,28));return Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString('utf8')}
}
const session={token:'T'.repeat(43),expiresAt:Date.now()+60_000}

test('missing or unusable vault files do not query the operating system keychain', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'ovelle-vault-unusable-'))
 const path = join(dir, 'ovelle-production-workflow-session.bin')
 const queried = []
 const vault = createSessionVault(dir, {
  ...storage,
  isEncryptionAvailable() { queried.push('availability'); throw new Error('Keychain unavailable') },
  decryptString() { queried.push('decrypt'); throw new Error('Keychain unavailable') },
 }, 'darwin', 'production')
 try {
  assert.equal(await vault.load(), null)
  for (const size of [0, 8_193]) {
   await writeFile(path, Buffer.alloc(size))
   assert.equal(await vault.load(), null)
  }
  assert.deepEqual(queried, [])
 } finally { await rm(dir, { recursive: true, force: true }) }
})

test('production workflow starts signed out without touching Keychain when the vault is absent', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'ovelle-vault-signed-out-'))
 let keychainQueries = 0
 let networkRequests = 0
 const vault = createSessionVault(dir, {
  ...storage,
  isEncryptionAvailable() { keychainQueries++; throw new Error('Keychain locked') },
 }, 'darwin', 'production')
 try {
  const workflow = createWorkflowService({
   origin: 'https://ovelle.org',
   vault,
   handoff: async () => assert.fail('A fresh session cannot start a handoff automatically'),
   openApproval: async () => assert.fail('A fresh session cannot start approval automatically'),
   fetcher: async () => { networkRequests++; throw new Error('Unexpected online verification') },
  })
  assert.deepEqual(await workflow.status(), { signedIn: false, persistent: false })
  assert.equal(keychainQueries, 0)
  assert.equal(networkRequests, 0)
 } finally { await rm(dir, { recursive: true, force: true }) }
})

test('production and development retain separate encrypted sessions',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ovelle-vault-environments-'))
 try {
  const dev=createSessionVault(dir,storage,'darwin','development'),prod=createSessionVault(dir,storage,'darwin','production')
  const production={...session,token:'P'.repeat(43)}
  assert.equal(await dev.save(session),true);assert.equal(await prod.load(),null)
  assert.equal(await prod.save(production),true)
  assert.deepEqual(await dev.load(),session);assert.deepEqual(await prod.load(),production)
  assert.equal(await prod.clear(),true);assert.deepEqual(await dev.load(),session)
 } finally {await rm(dir,{recursive:true,force:true})}
})

test('vault encrypts, restores and rejects tampered sessions',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ovelle-vault-'))
 try {
  const vault=createSessionVault(dir,storage,'darwin'),path=join(dir,'ovelle-workflow-session.bin')
  assert.equal(await vault.save(session),true)
  const data=await readFile(path);assert.equal(data.includes(session.token),false)
  await t.test('file permissions are owner-only on POSIX', {
   skip: process.platform==='win32' && 'Windows does not expose POSIX file permission bits',
  },async()=>assert.equal((await stat(path)).mode & 0o777,0o600))
  assert.deepEqual(await vault.load(),session)
  data[data.length-1]^=1;await writeFile(path,data)
  assert.equal(await vault.load(),null)
  assert.equal(await vault.clear(),true)
 } finally {await rm(dir,{recursive:true,force:true})}
})

test('vault refuses insecure or unavailable storage and does not follow symlinks',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ovelle-vault-'))
 try {
  for(const insecure of [{...storage,getSelectedStorageBackend:()=> 'basic_text'},{...storage,isEncryptionAvailable:()=>false}]){
   const vault=createSessionVault(dir,insecure,'linux');assert.equal(await vault.save(session),false);assert.equal(await vault.load(),null)
  }
  await t.test('does not follow a file symlink',async t=>{
   const target=join(dir,'target'),path=join(dir,'ovelle-workflow-session.bin')
   await writeFile(target,storage.encryptString(JSON.stringify(session)))
   try {await symlink(target,path)} catch(error) {
    if(process.platform==='win32' && error.code==='EPERM') {
     t.skip('Windows denied creation of the test symlink; symlink resistance remains unverified')
     return
    }
    throw error
   }
   const vault=createSessionVault(dir,storage,'darwin');assert.equal(await vault.load(),null);assert.equal(await vault.clear(),true)
   assert.ok((await stat(target)).isFile())
  })
 } finally {await rm(dir,{recursive:true,force:true})}
})
