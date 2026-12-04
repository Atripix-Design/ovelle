import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { sealOrganizationBackup } from '../organization-backup-envelope.mjs'
import {
  format as recoveryFormat, maximumRecoveryRowsPerTable, recoveryCapturePageBytes, recoveryCapturePageRows, schemas as recoverySchemas,
} from '../../src/cloudflare/stage0/domain/organization-recovery-schema.mjs'
import { runScheduledBackup } from '../run-scheduled-backup.mjs'

const command = fileURLToPath(new URL('../recover-organization.mjs', import.meta.url))
const migrations = new URL('../../migrations/', import.meta.url)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const firstPdf = Buffer.from('%PDF-1.7\nFirst private version\n%%EOF')
const secondPdf = Buffer.from('%PDF-1.7\nSecond private version\n%%EOF')

function fixture(t, { includeRecoveryEpoch = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ovelle-recovery-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function database(filename, mutate) {
    const db = new DatabaseSync(join(dir, filename))
    try { return mutate(db) } finally { db.close() }
  }
  for (const filename of ['source.sqlite', 'target.sqlite']) {
    writeFileSync(join(dir, filename), '', { mode: 0o600 })
    database(filename, db => {
      db.exec('PRAGMA synchronous=OFF; BEGIN')
      for (const filename of readdirSync(migrations).filter(name => /^\d{4}_.*\.sql$/.test(name)).sort()) {
        if (!includeRecoveryEpoch && /_recovery_capture_epoch[.]sql$/.test(filename)) continue
        db.exec(readFileSync(new URL(filename, migrations), 'utf8'))
      }
      db.exec(`
        INSERT INTO accounts(id,email,display_name,email_verified_at,created_at)
        VALUES('owner','private-owner@example.test','Owner',1,1),('other-owner','other@example.test','Other',1,1);
        INSERT INTO organizations(id,name,owner_account_id,created_by_account_id,created_at)
        VALUES('food-bank','Test Food Bank','owner','owner',1),('other-org','Other Organization','other-owner','other-owner',1);
        INSERT INTO sessions(id,account_id,token_digest,transport,method,assurance,account_security_version,created_at,authenticated_at,expires_at)
        VALUES('audit-session','owner','${'d'.repeat(64)}','desktop','password','authenticated',1,1,1,100000);
        INSERT INTO programs(id,organization_id,name) VALUES('other-program','other-org','Another Organization Only');
        INSERT INTO giving_records(organization_id,id,supporter,fund,amount_cents,date,status,interval_count,interval_unit,actor_account_id,session_id,request_id,created_at)
        VALUES('food-bank','future-gift','Private Gift','Pantry',321,'2026-12-01','scheduled',1,'month','owner','audit-session','request',1);
        INSERT INTO giving_square_attempts(state_digest,organization_id,actor_account_id,session_id,transport,environment,generation,created_at,expires_at,status)
        VALUES('${'e'.repeat(64)}','food-bank','owner','audit-session','desktop','sandbox',1,1,100,'started');
      `)
      db.exec('COMMIT')
    })
  }
  database('source.sqlite', db => {
    db.exec(`
      INSERT INTO programs(id,organization_id,name) VALUES('pantry','food-bank','Pantry');
      INSERT INTO locations(id,organization_id,name) VALUES('kitchen','food-bank','Community Kitchen');
      INSERT INTO volunteer_people VALUES('person','food-bank','Fictional Volunteer',1);
      INSERT INTO volunteer_people_scopes VALUES('food-bank','person','pantry','kitchen');
      INSERT INTO volunteer_occurrences VALUES('shift','food-bank','pantry','kitchen','Food sorting',120000,240000,3,'published');
      INSERT INTO volunteer_role_requirements VALUES('food-bank','shift','sorting','Sorting',3);
      INSERT INTO volunteer_assignments VALUES('late-cancellation','food-bank','shift','person','sorting','canceled',1);
      INSERT INTO volunteer_email_outbox(organization_id,assignment_id,recipient_account_id,preference_id,kind,event_key,shift_title,service_starts_at,created_at,updated_at,next_attempt_at)
      VALUES('food-bank','late-cancellation','owner','prior-opt-in','shift_canceled','old-event','Food sorting',120000,15,15,15);
    `)
    const addDocument = db.prepare(`INSERT INTO volunteer_document_versions
      VALUES(?, 'food-bank','person','pantry','kitchen','z-first',?,'Release form',?,?,'owner','audit-session',?,?,1)`)
    addDocument.run('z-first', 1, firstPdf, hash(firstPdf), 'first-request', 'first-upload')
    addDocument.run('a-second', 2, secondPdf, hash(secondPdf), 'second-request', 'second-upload')
    db.exec("INSERT INTO volunteer_document_acknowledgements VALUES('z-first','owner','audit-session','review-request',2)")
  })
  function run(action, filename, extra = [], organization = 'food-bank', owner = 'owner', workspace = dir, output = 'backup.json') {
    return JSON.parse(execFileSync(process.execPath, [
      '--experimental-sqlite', command, action, workspace, filename, organization, owner, output, ...extra,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  }
  return { dir, database, run }
}

function failure(action, pattern, status = 1) {
  assert.throws(action, error => error.status === status && pattern.test([error.stderr, error.stdout].join('\n')))
}

const recoveryAttendanceLink = `
  INSERT INTO accounts(id,email,display_name,email_verified_at,created_at)
    VALUES('original-reviewer','reviewer@example.test','Reviewer',1,1);
  INSERT INTO sessions(id,account_id,token_digest,transport,method,assurance,account_security_version,
    created_at,authenticated_at,expires_at,revoked_at)
    VALUES('reviewer-audit','original-reviewer','${'c'.repeat(64)}','desktop','password','authenticated',1,1,1,100000,2);
  INSERT OR IGNORE INTO programs(id,organization_id,name) VALUES('pantry','food-bank','Pantry');
  INSERT OR IGNORE INTO locations(id,organization_id,name) VALUES('kitchen','food-bank','Community Kitchen');
  INSERT OR IGNORE INTO volunteer_people VALUES('person','food-bank','Fictional Volunteer',1);
  INSERT OR IGNORE INTO volunteer_occurrences VALUES('shift','food-bank','pantry','kitchen','Food sorting',120000,240000,3,'published');
  INSERT OR IGNORE INTO volunteer_role_requirements VALUES('food-bank','shift','sorting','Sorting',3);
  INSERT INTO volunteer_people VALUES('legacy-person','food-bank','Legacy Volunteer',1);
  INSERT INTO volunteer_readiness VALUES('food-bank','shift','sorting','person','ready','owner',5);
  INSERT INTO volunteer_readiness VALUES('food-bank','shift','sorting','legacy-person','ready','owner',5);
`
const recoveryAssignment = `INSERT INTO volunteer_assignments
  VALUES('service-assignment','food-bank','shift','person','sorting','confirmed',10)`
const recoverySubmission = `INSERT INTO volunteer_hours_submissions
  VALUES('service-hours','food-bank','service-assignment',60000,10860000,0,'approved')`
const firstServiceApproval = `INSERT INTO volunteer_hours_decisions
  VALUES('z-approval','food-bank','service-hours','original-reviewer','approve',180,NULL,50)`
const finalServiceApproval = `INSERT INTO volunteer_hours_decisions
  VALUES('a-adjustment','food-bank','service-hours','original-reviewer','adjust',165,'Receipt checked',50)`

function historyFixture(t) {
  const context = fixture(t)
  const { database } = context
  database('source.sqlite', db => db.exec(`
    ${recoveryAttendanceLink};
    ${recoveryAssignment};
    INSERT INTO volunteer_attendance VALUES('food-bank','service-assignment',60000,10860000);
    ${recoverySubmission};
    ${firstServiceApproval};
    ${finalServiceApproval};
    INSERT INTO volunteer_correction_requests VALUES
      ('z-request','food-bank','service-assignment','Correct original time','owner','audit-session','request-1',20),
      ('a-request','food-bank','service-assignment','Correct final clock-out','owner','audit-session','request-2',20);
    INSERT INTO volunteer_correction_resolutions VALUES
      ('z-resolution','food-bank','z-request',NULL,120000,10800000,'original-reviewer','reviewer-audit','resolution-1',50),
      ('a-resolution','food-bank','a-request','a-adjustment',120000,10020000,'original-reviewer','reviewer-audit','resolution-2',50);
    INSERT INTO volunteer_audit_events VALUES
      ('check-in','food-bank','service-assignment','owner','audit-session','attendance-1','attendance.check_in',60000),
      ('check-out','food-bank','service-assignment','owner','audit-session','attendance-2','attendance.check_out',10860000);
    INSERT INTO volunteer_assignments VALUES('legacy-assignment','food-bank','shift','legacy-person','sorting','confirmed',10);
    INSERT INTO volunteer_attendance VALUES('food-bank','legacy-assignment',60000,NULL);
    INSERT INTO volunteer_hours_submissions VALUES('legacy-pending','food-bank','legacy-assignment',60000,120000,0,'pending');
    INSERT INTO volunteer_presence_events VALUES
      ('z-absence','food-bank','late-cancellation','no_show','Staff checked in', 'owner','audit-session','presence-1',20),
      ('a-presence','food-bank','late-cancellation','expected','Status corrected', 'owner','audit-session','presence-2',20);
    INSERT INTO volunteer_assignment_cancellations VALUES
      ('food-bank','late-cancellation','owner','audit-session','cancellation-1','Assignment withdrawn',21);
    INSERT INTO locations(id,organization_id,name) VALUES('other-location','other-org','Other Location');
    INSERT INTO volunteer_people VALUES('other-person','other-org','Private Out-of-Scope Person',1);
    INSERT INTO volunteer_occurrences VALUES('other-shift','other-org','other-program','other-location','Other shift',120000,240000,1,'published');
    INSERT INTO volunteer_role_requirements VALUES('other-org','other-shift','other-role','Other Role',1);
    INSERT INTO volunteer_readiness VALUES('other-org','other-shift','other-role','other-person','ready','other-owner',5);
    INSERT INTO volunteer_assignments VALUES('other-private-assignment','other-org','other-shift','other-person','other-role','confirmed',1);
    INSERT INTO volunteer_attendance VALUES('other-org','other-private-assignment',60000,120000);
  `))
  database('target.sqlite', db => db.exec(recoveryAttendanceLink))
  return context
}

test('recovery epoch migration covers every V2 archive selector table and column', t => {
  const { database } = fixture(t)
  database('source.sqlite', db => {
    const triggers = db.prepare("SELECT tbl_name,name,sql FROM sqlite_schema WHERE type='trigger' AND name LIKE 'recovery_epoch_%'").all()
    const specs = recoverySchemas.get(recoveryFormat)
    for (const { name, columns, order, where } of specs) {
      const contributors = [name, ...Array.from(where.matchAll(/FROM ([a-z_]+)/gi), hit => hit[1])]
      for (const contributor of contributors) {
        for (const action of ['insert', 'update', 'delete']) {
          assert.ok(triggers.some(trigger => trigger.tbl_name === contributor && trigger.name === `recovery_epoch_${contributor}_${action}`),
            `Missing ${action} epoch trigger for ${contributor}`)
        }
      }
      const { sql } = triggers.find(trigger => trigger.name === `recovery_epoch_${name}_update`)
      for (const column of [...columns, ...(order === 'rowid' ? ['rowid'] : [])]) {
        assert.ok(sql.includes(`OLD.${column} IS NOT NEW.${column}`), `Missing ${name}.${column} comparison`)
      }
    }
  })
})

test('recovery still restores a detached target predating the epoch migration', t => {
  const { run, dir } = fixture(t, { includeRecoveryEpoch: false })
  run('export', 'source.sqlite')
  const preview = run('preview', 'target.sqlite')
  assert.equal(preview.ready, true)
  const result = run('restore', 'target.sqlite', ['restored.sqlite', preview.planSha256])
  assert.equal(result.restored, true)
  assert.equal(statSync(join(dir, 'restored.sqlite')).mode & 0o777, 0o600)
})

test('legacy v1 plaintext and encrypted payloads still restore without requiring v2 history', t => {
  const { dir, run, database } = fixture(t)
  run('export', 'source.sqlite')
  const archive = JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8'))
  const legacyNames = ['programs', 'locations', 'volunteer_people', 'volunteer_people_scopes', 'volunteer_occurrences',
    'volunteer_role_requirements', 'volunteer_document_versions', 'volunteer_document_acknowledgements']
  const data = { ...archive.data, format: 'ovelle-organization-recovery-v1',
    records: Object.fromEntries(legacyNames.map(name => [name, archive.data.records[name]])) }
  const legacy = Buffer.from(JSON.stringify({ data, sha256: hash(JSON.stringify(data)) }))
  writeFileSync(join(dir, 'backup.json'), legacy)
  const preview = run('preview', 'target.sqlite')
  assert.deepEqual(Object.keys(preview.counts), legacyNames)
  assert.equal(run('restore', 'target.sqlite', ['portable-v1.sqlite', preview.planSha256]).inserts, 9)
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  writeFileSync(join(dir, 'v1.ovelle'), sealOrganizationBackup(legacy, Buffer.from(publicKey)), { mode: 0o600 })
  writeFileSync(join(dir, 'recipient-private.pem'), privateKey, { mode: 0o600 })
  run('unlock-backup', 'v1.ovelle', ['recipient-private.pem'], 'food-bank', 'owner', dir, 'opened-v1.json')
  assert.deepEqual(readFileSync(join(dir, 'opened-v1.json')), legacy)
  const plan = run('preview', 'target.sqlite', [], 'food-bank', 'owner', dir, 'opened-v1.json')
  assert.equal(run('restore', 'target.sqlite', ['encrypted-v1.sqlite', plan.planSha256], 'food-bank', 'owner', dir, 'opened-v1.json').inserts, 9)
  database('encrypted-v1.sqlite', db => assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []))
})

test('v2 restores scope, original reviewers, correction evidence and legacy open attendance, and can be retried', t => {
  const { dir, database, run } = historyFixture(t)
  run('export', 'source.sqlite')
  const archive = readFileSync(join(dir, 'backup.json'), 'utf8')
  assert.equal(JSON.parse(archive).data.format, 'ovelle-organization-recovery-v2')
  for (const excluded of ['other-private-assignment', 'reviewer@example.test', 'c'.repeat(64), 'old-event', 'Private Gift']) {
    assert.equal(archive.includes(excluded), false)
  }
  const plan = run('preview', 'target.sqlite')
  assert.equal(plan.ready, true)
  assert.equal(run('restore', 'target.sqlite', ['recovered.sqlite', plan.planSha256]).restored, true)
  database('recovered.sqlite', db => {
    const decisions = db.prepare('SELECT decision,approved_minutes,reviewer_account_id FROM volunteer_hours_decisions ORDER BY rowid').all()
    assert.deepEqual(decisions.map(Object.values), [['approve', 180, 'original-reviewer'], ['adjust', 165, 'original-reviewer']])
    const timestamps = db.prepare(`SELECT t.checked_in_at AS originalIn,t.checked_out_at AS originalOut,
      e.checked_in_at AS effectiveIn,e.checked_out_at AS effectiveOut FROM volunteer_attendance t
      JOIN volunteer_effective_attendance e ON e.organization_id=t.organization_id AND e.assignment_id=t.assignment_id
      WHERE t.organization_id='food-bank' AND t.assignment_id='service-assignment'`).get()
    assert.deepEqual({ ...timestamps }, { originalIn: 60000, originalOut: 10860000, effectiveIn: 120000, effectiveOut: 10020000 })
    assert.equal(db.prepare("SELECT checked_out_at FROM volunteer_attendance WHERE assignment_id='legacy-assignment'").get().checked_out_at, null)
    assert.equal(db.prepare("SELECT state FROM volunteer_hours_submissions WHERE id='legacy-pending'").get().state, 'pending')
    assert.equal(db.prepare('SELECT count(*) AS total FROM volunteer_audit_events').get().total, 2)
    assert.equal(db.prepare("SELECT status FROM volunteer_assignments WHERE id='late-cancellation'").get().status, 'canceled')
    assert.equal(db.prepare("SELECT state FROM volunteer_current_presence WHERE assignment_id='late-cancellation'").get().state, 'expected')
    assert.equal(db.prepare('SELECT reason FROM volunteer_assignment_cancellations').get().reason, 'Assignment withdrawn')
    assert.equal(db.prepare('SELECT count(*) AS total FROM volunteer_placement_notices').get().total, 0)
    assert.equal(db.prepare("SELECT revoked_at FROM sessions WHERE id='reviewer-audit'").get().revoked_at, 2)
    assert.equal(db.prepare('SELECT count(*) AS total FROM volunteer_email_outbox').get().total, 0)
    assert.equal(db.prepare("SELECT count(*) AS total FROM volunteer_attendance WHERE organization_id='other-org'").get().total, 0)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  })
  const repeated = run('preview', 'recovered.sqlite')
  assert.equal(run('restore', 'recovered.sqlite', ['retry.sqlite', repeated.planSha256]).inserts, 0)
})

test('history restore refuses missing readiness, diverging decision order, and outbound notification effects', t => {
  const { dir, database, run } = historyFixture(t)
  run('export', 'source.sqlite')
  for (const name of ['no-readiness.sqlite', 'no-audit-session.sqlite', 'diverged.sqlite', 'prefix.sqlite', 'notify.sqlite', 'placement.sqlite']) {
    writeFileSync(join(dir, name), readFileSync(join(dir, 'target.sqlite')), { mode: 0o600 })
  }
  database('no-readiness.sqlite', db => db.exec("DELETE FROM volunteer_readiness WHERE organization_id='food-bank'"))
  failure(() => run('preview', 'no-readiness.sqlite'), /requires matching effective readiness/)
  database('no-audit-session.sqlite', db => db.exec("DELETE FROM sessions WHERE id='reviewer-audit'"))
  failure(() => run('preview', 'no-audit-session.sqlite'), /requires the original actor and audit session/)
  database('diverged.sqlite', db => db.exec(`${recoveryAssignment}; ${recoverySubmission}; ${finalServiceApproval};`))
  failure(() => run('preview', 'diverged.sqlite'), /history is out of order/)
  database('prefix.sqlite', db => db.exec(`${recoveryAssignment}; ${recoverySubmission}; ${firstServiceApproval};`))
  const prefix = run('preview', 'prefix.sqlite')
  assert.deepEqual(prefix.counts.volunteer_hours_decisions, { insert: 1, identical: 1, conflict: 0 })
  assert.equal(run('restore', 'prefix.sqlite', ['prefix-recovered.sqlite', prefix.planSha256]).restored, true)
  database('notify.sqlite', db => db.exec(`
    ${recoveryAssignment};
    INSERT INTO volunteer_portal_invitations(id,token_digest,organization_id,occurrence_id,role_id,person_id,contact_proof,
      issuer_membership_id,issuer_membership_version,created_at,expires_at,account_id,assignment_id)
      SELECT 'target-invite','${'a'.repeat(64)}','food-bank','shift','sorting','person','${'b'.repeat(43)}',
        id,version,1,100,'owner','service-assignment'
      FROM organization_memberships WHERE organization_id='food-bank' AND account_id='owner';
    INSERT INTO volunteer_email_preferences VALUES('owner','owner-opt-in','private-owner@example.test',1);
    CREATE TRIGGER refuse_any_test_delivery BEFORE INSERT ON volunteer_email_outbox
      BEGIN SELECT RAISE(ABORT, 'recovery attempted to create an outbound row'); END;
  `))
  failure(() => run('preview', 'notify.sqlite'), /would enqueue volunteer hours email/)
  database('notify.sqlite', db => {
    assert.equal(db.prepare('SELECT count(*) AS total FROM volunteer_email_outbox').get().total, 0)
    assert.equal(db.prepare('SELECT count(*) AS total FROM volunteer_hours_decisions').get().total, 0)
  })
  database('placement.sqlite', db => db.exec(`
    INSERT INTO volunteer_assignments VALUES('late-cancellation','food-bank','shift','person','sorting','canceled',1);
    INSERT INTO volunteer_placement_notices VALUES('food-bank','late-cancellation',0,'confirmed','Food sorting','Kitchen',120000,240000,1);
  `))
  failure(() => run('preview', 'placement.sqlite'), /would append a volunteer placement notice/)
})

test('private snapshot recovers related records and document bytes in an independent clone', t => {
  const { dir, database, run } = fixture(t)
  const original = readFileSync(join(dir, 'target.sqlite'))
  const copy = run('export', 'source.sqlite')
  assert.equal(copy.rows.volunteer_document_versions, 2)
  assert.equal(statSync(join(dir, 'backup.json')).mode & 0o777, 0o600)
  const archive = readFileSync(join(dir, 'backup.json'), 'utf8')
  for (const excluded of ['private-owner@example.test', 'Private Gift', 'Another Organization Only', 'old-event', 'd'.repeat(64), 'e'.repeat(64)]) {
    assert.equal(archive.includes(excluded), false)
  }
  const preview = run('preview', 'target.sqlite')
  assert.equal(preview.ready, true)
  assert.deepEqual(preview.counts.volunteer_document_versions, { insert: 2, identical: 0, conflict: 0 })
  assert.deepEqual(readFileSync(join(dir, 'target.sqlite')), original)
  const restored = run('restore', 'target.sqlite', ['recovered.sqlite', preview.planSha256])
  assert.equal(restored.inserts, 9)
  assert.equal(statSync(join(dir, 'recovered.sqlite')).mode & 0o777, 0o600)
  assert.deepEqual(readFileSync(join(dir, 'target.sqlite')), original)
  database('recovered.sqlite', db => {
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    assert.equal(db.prepare(`SELECT count(*) total FROM volunteer_occurrences o
      JOIN volunteer_role_requirements r ON r.organization_id=o.organization_id AND r.occurrence_id=o.id
      JOIN programs p ON p.id=o.program_id AND p.organization_id=o.organization_id
      JOIN locations l ON l.id=o.location_id AND l.organization_id=o.organization_id
      WHERE o.organization_id='food-bank' AND r.name='Sorting' AND p.name='Pantry' AND l.name='Community Kitchen'`).get().total, 1)
    const versions = db.prepare(`SELECT v.content, v.document_id, a.created_at FROM volunteer_document_versions v
      LEFT JOIN volunteer_document_acknowledgements a ON a.version_id=v.id
      JOIN volunteer_people_scopes s ON s.organization_id=v.organization_id AND s.person_id=v.person_id
        AND s.program_id=v.program_id AND s.location_id=v.location_id ORDER BY v.version_number`).all()
    assert.deepEqual(versions.map(version => Buffer.from(version.content)), [firstPdf, secondPdf])
    assert.deepEqual(versions.map(version => [version.document_id, version.created_at]), [['z-first', 2], ['z-first', null]])
    assert.equal(db.prepare("SELECT count(*) n FROM programs WHERE organization_id='other-org'").get().n, 1)
    assert.equal(db.prepare('SELECT count(*) n FROM volunteer_email_outbox').get().n, 0)
    assert.equal(db.prepare('SELECT count(*) n FROM volunteer_assignments').get().n, 0)
    assert.deepEqual({ ...db.prepare('SELECT id, amount_cents, status FROM giving_records').get() },
      { id: 'future-gift', amount_cents: 321, status: 'scheduled' })
    assert.equal(db.prepare('SELECT count(*) n FROM giving_square_attempts').get().n, 1)
    assert.equal(db.prepare('SELECT count(*) n FROM giving_schedule_ends').get().n, 0)
  })
  assert.equal(run('preview', 'recovered.sqlite').counts.volunteer_document_versions.identical, 2)
})

test('scope, changed plans, record conflicts and unsafe file permissions fail closed', t => {
  const { dir, database, run } = fixture(t)
  failure(() => run('export', 'source.sqlite', [], 'food-bank', 'other-owner'), /active owner/)
  run('export', 'source.sqlite')
  failure(() => run('preview', 'target.sqlite', [], 'other-org', 'other-owner'), /organization, owner or format/)
  const preview = run('preview', 'target.sqlite')
  failure(() => run('restore', 'target.sqlite', ['source.sqlite', preview.planSha256]), /EEXIST/)
  database('target.sqlite', db => {
    db.exec("INSERT INTO programs(id,organization_id,name) VALUES('added','food-bank','Added after preview')")
  })
  failure(() => run('restore', 'target.sqlite', ['recovered.sqlite', preview.planSha256]), /preview has changed/)
  assert.equal(existsSync(join(dir, 'recovered.sqlite')), false)
  database('target.sqlite', db => {
    db.exec("INSERT INTO programs(id,organization_id,name) VALUES('pantry','food-bank','Changed title')")
  })
  failure(() => run('preview', 'target.sqlite'), /"conflict": 1/, 2)
  assert.equal(existsSync(join(dir, 'recovered.sqlite')), false)
  chmodSync(join(dir, 'backup.json'), 0o640)
  failure(() => run('preview', 'target.sqlite'), /private, regular/)
  symlinkSync(join(dir, 'target.sqlite'), join(dir, 'alias.sqlite'))
  chmodSync(join(dir, 'backup.json'), 0o600)
  failure(() => run('preview', 'alias.sqlite'), /private, regular/)
})

test('preflight refuses a trigger that touches other records', t => {
  const { dir, database, run } = fixture(t)
  run('export', 'source.sqlite')
  database('target.sqlite', db => {
    db.exec(`CREATE TRIGGER unexpected_gift AFTER INSERT ON programs WHEN NEW.organization_id='food-bank' BEGIN
      INSERT INTO giving_records(organization_id,id,supporter,fund,amount_cents,date,status,actor_account_id,session_id,request_id,created_at)
      VALUES('food-bank','new-gift','Unexpected Gift','Pantry',321,'2026-12-01','received','owner','audit-session','request',1);
      END;`)
  })
  failure(() => run('preview', 'target.sqlite'), /unexpected trigger side effect/)
  database('target.sqlite', db => {
    assert.equal(db.prepare('SELECT count(*) n FROM giving_records').get().n, 1)
  })
})

test('altered PDF bytes and missing audit session are never accepted', t => {
  const { dir, database, run } = fixture(t)
  run('export', 'source.sqlite')
  const archive = join(dir, 'backup.json')
  const original = readFileSync(archive, 'utf8')
  const parsed = JSON.parse(original)
  parsed.data.records.volunteer_document_versions[0][8] = Buffer.from('malformed bytes').toString('base64')
  writeFileSync(archive, JSON.stringify(parsed))
  failure(() => run('preview', 'target.sqlite'), /snapshot integrity/)
  parsed.sha256 = hash(JSON.stringify(parsed.data))
  writeFileSync(archive, JSON.stringify(parsed))
  failure(() => run('preview', 'target.sqlite'), /document integrity/)
  writeFileSync(archive, original)
  database('target.sqlite', db => {
    db.exec(`PRAGMA foreign_keys=OFF;
      DROP TRIGGER giving_square_attempt_no_delete;
      DROP TRIGGER giving_records_no_delete;
      DELETE FROM giving_square_attempts; DELETE FROM giving_records; DELETE FROM sessions;`)
  })
  failure(() => run('preview', 'target.sqlite'), /FOREIGN KEY constraint failed/)
})

test('encrypted retention requires only a public key and restores from a separate recovery workspace', t => {
  const { dir, run } = fixture(t)
  const recoveryDir = mkdtempSync(join(tmpdir(), 'ovelle-backup-recovery-'))
  t.after(() => rmSync(recoveryDir, { recursive: true, force: true }))
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  writeFileSync(join(dir, 'recipient.pem'), publicKey, { mode: 0o600 })
  writeFileSync(join(recoveryDir, 'private.pem'), privateKey, { mode: 0o600 })
  writeFileSync(join(recoveryDir, 'target.sqlite'), readFileSync(join(dir, 'target.sqlite')), { mode: 0o600 })

  const receipt = run('backup', 'source.sqlite', ['recipient.pem'], 'food-bank', 'owner', dir, 'sealed.ovelle')
  assert.equal(receipt.rows.volunteer_document_versions, 2)
  assert.equal(existsSync(join(dir, 'backup.json')), false)
  assert.equal(existsSync(join(dir, 'private.pem')), false)
  const bytes = readFileSync(join(dir, 'sealed.ovelle'))
  assert.equal(bytes.length, receipt.encryptedBytes)
  assert.equal(hash(bytes), receipt.encryptedSha256)
  for (const plaintext of ['food-bank', 'Fictional Volunteer', firstPdf, secondPdf]) assert.equal(bytes.includes(plaintext), false)
  assert.equal(statSync(join(dir, 'sealed.ovelle')).mode & 0o777, 0o600)
  failure(() => run('backup', 'source.sqlite', ['recipient.pem'], 'food-bank', 'owner', dir, 'sealed.ovelle'), /EEXIST/)

  const tampered = Buffer.from(bytes)
  tampered[tampered.length - 1] ^= 1
  writeFileSync(join(recoveryDir, 'sealed.ovelle'), tampered, { mode: 0o600 })
  const unlock = (organization = 'food-bank', key = 'private.pem') =>
    run('unlock-backup', 'sealed.ovelle', [key], organization, 'owner', recoveryDir)
  failure(unlock, /authentication failed/)
  assert.equal(existsSync(join(recoveryDir, 'backup.json')), false)
  writeFileSync(join(recoveryDir, 'sealed.ovelle'), bytes)
  writeFileSync(join(recoveryDir, 'wrong.pem'), publicKey, { mode: 0o600 })
  failure(() => unlock('food-bank', 'wrong.pem'), /expected type/)
  const alternate = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  writeFileSync(join(recoveryDir, 'other-recipient.pem'), alternate.privateKey, { mode: 0o600 })
  failure(() => unlock('food-bank', 'other-recipient.pem'), /different recovery recipient/)
  failure(() => unlock('wrong-org'), /organization, owner or format mismatch/)
  assert.deepEqual(unlock(), receipt)

  const preview = run('preview', 'target.sqlite', [], 'food-bank', 'owner', recoveryDir)
  assert.equal(preview.ready, true)
  assert.equal(run('restore', 'target.sqlite', ['recovered.sqlite', preview.planSha256], 'food-bank', 'owner', recoveryDir).inserts, 9)
  const db = new DatabaseSync(join(recoveryDir, 'recovered.sqlite'), { readOnly: true })
  try {
    const rows = db.prepare(`SELECT version_number, content, content_sha256, a.created_at FROM volunteer_document_versions v
      LEFT JOIN volunteer_document_acknowledgements a ON a.version_id=v.id ORDER BY v.version_number`).all()
    assert.deepEqual(rows.map(row => hash(row.content)), [hash(firstPdf), hash(secondPdf)])
    assert.deepEqual(rows.map(row => row.content_sha256), [hash(firstPdf), hash(secondPdf)])
    assert.deepEqual(rows.map(row => row.created_at), [2, null])
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally { db.close() }
})

const snapshotDay = '2026-12-03'

function scheduledFixture(t, { createFixture = fixture, copyRawSource = true } = {}) {
  const existing = createFixture(t)
  const { dir } = existing
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const backupDir = mkdtempSync(join(tmpdir(), 'ovelle-schedule-writer-'))
  t.after(() => rmSync(backupDir, { force: true, recursive: true }))
  writeFileSync(join(backupDir, 'recipient.pem'), publicKey, { mode: 0o600 })
  if (copyRawSource) {
    writeFileSync(join(backupDir, `source-${snapshotDay}.sqlite`), readFileSync(join(dir, 'source.sqlite')), { mode: 0o600 })
  }
  const environment = {
    OVELLE_BACKUP_ORGANIZATION: 'food-bank', OVELLE_BACKUP_OWNER: 'owner',
    OVELLE_BACKUP_PUBLIC_KEY_SHA256: hash(publicKey), OVELLE_BACKUP_R2_ACCOUNT_ID: 'a'.repeat(32),
    OVELLE_BACKUP_R2_BUCKET: 'ovelle-backup-fixture', OVELLE_BACKUP_R2_MANAGED_HOST: `pub-${'b'.repeat(32)}.r2.dev`,
    OVELLE_BACKUP_R2_ACCESS_KEY_ID: 'fixture-access-key', OVELLE_BACKUP_R2_SECRET_ACCESS_KEY: 'fixture-secret-key',
  }
  return { ...existing, backupDir, environment, privateKey }
}

function s3Fixture(expectedSessionToken) {
  const objects = new Map()
  const attempts = []
  const privacyChecks = []
  let lostResponse = false
  const failure = (statusCode, code) => ({ response: {
    statusCode, headers: { 'content-type': 'application/xml' }, body: Readable.from([`<Error><Code>${code}</Code></Error>`]),
  } })
  return {
    objects, attempts, privacyChecks,
    loseNextWriteResponse: () => { lostResponse = true },
    request: async (url, options) => {
      assert.equal(options.redirect, 'error')
      assert.equal(options.headers, undefined)
      privacyChecks.push(new URL(url).hostname)
      return url.includes('.r2.dev/') ? new Response(null, { status: 403 }) :
        new Response('<Code>InvalidArgument</Code><Message>Authorization</Message>', { status: 400 })
    },
    requestHandler: { async handle(request) {
      assert.equal(request.protocol, 'https:')
      assert.equal(request.hostname, `${'a'.repeat(32)}.r2.cloudflarestorage.com`)
      assert.match(request.path, /^\/ovelle-backup-fixture\/organization-recovery\/v1\/[a-f0-9]{64}\/2026-12-03\.ovelle$/)
      assert.match(request.headers.authorization, /^AWS4-HMAC-SHA256 Credential=fixture-access-key\//)
      assert.equal(JSON.stringify(request.headers).includes('fixture-secret-key'), false)
      assert.equal(request.headers['x-amz-security-token'], expectedSessionToken)
      if (expectedSessionToken) assert.match(request.headers.authorization, /SignedHeaders=[^,]*x-amz-security-token/)
      attempts.push(request.method)
      const existing = objects.get(request.path)
      if (request.method === 'PUT') {
        assert.equal(request.headers['if-none-match'], '*')
        if (existing) return failure(412, 'PreconditionFailed')
        const bytes = Buffer.from(request.body)
        objects.set(request.path, { bytes, metadata: {
          'x-amz-meta-snapshot-sha256': request.headers['x-amz-meta-snapshot-sha256'],
          'x-amz-meta-encrypted-sha256': request.headers['x-amz-meta-encrypted-sha256'],
        } })
        if (lostResponse) {
          lostResponse = false
          throw new Error('Fixture connection dropped after commit.')
        }
        return { response: { statusCode: 200, headers: {} } }
      }
      assert.equal(request.method, 'GET')
      if (!existing) return failure(404, 'NoSuchKey')
      return { response: { statusCode: 200, headers: {
        'content-length': String(existing.bytes.length), ...existing.metadata,
      }, body: Readable.from([existing.bytes]) } }
    } },
  }
}

test('scheduled encrypted backup verifies lost responses, concurrent retries and independent offline restoration', async t => {
  const { dir, backupDir, environment, privateKey, run, database } = scheduledFixture(t)
  const storage = s3Fixture()
  const options = { environment, ...storage }
  storage.loseNextWriteResponse()
  const [first, concurrent] = await Promise.all([
    runScheduledBackup(backupDir, snapshotDay, options),
    runScheduledBackup(backupDir, snapshotDay, options),
  ])
  const retry = await runScheduledBackup(backupDir, snapshotDay, options)
  assert.equal(storage.objects.size, 1)
  assert.deepEqual(storage.attempts.toSorted(), ['GET', 'GET', 'GET', 'PUT', 'PUT', 'PUT'])
  assert.deepEqual(first, concurrent)
  assert.deepEqual(first, retry)
  assert.equal(retry.reused, true)
  assert.equal(Object.values(retry.rows).reduce((sum, count) => sum + count, 0), 9)
  assert.equal(retry.rows.volunteer_document_versions, 2)
  assert.equal(retry.rows.volunteer_document_acknowledgements, 1)
  assert.equal(storage.privacyChecks.length, 12)
  assert.deepEqual(readdirSync(backupDir).sort(), ['recipient.pem', `source-${snapshotDay}.sqlite`])

  const [object] = storage.objects.values()
  assert.equal(hash(object.bytes), retry.encryptedSha256)
  for (const value of ['Fictional Volunteer', firstPdf, secondPdf]) assert.equal(object.bytes.includes(value), false)
  writeFileSync(join(dir, 'scheduled.ovelle'), object.bytes, { mode: 0o600 })
  writeFileSync(join(dir, 'private.pem'), privateKey, { mode: 0o600 })
  run('unlock-backup', 'scheduled.ovelle', ['private.pem'])
  const archive = readFileSync(join(dir, 'backup.json'), 'utf8')
  for (const value of ['private-owner@example.test', 'Another Organization Only', 'Private Gift', 'old-event', 'd'.repeat(64), 'e'.repeat(64)]) {
    assert.equal(archive.includes(value), false)
  }
  const preview = run('preview', 'target.sqlite')
  assert.equal(preview.ready, true)
  assert.equal(run('restore', 'target.sqlite', ['recovered.sqlite', preview.planSha256]).inserts, 9)
  database('recovered.sqlite', db => {
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    const docs = db.prepare(`SELECT version_number, content, a.created_at
      FROM volunteer_document_versions v LEFT JOIN volunteer_document_acknowledgements a ON a.version_id=v.id
      ORDER BY version_number`).all()
    assert.deepEqual(docs.map(row => hash(row.content)), [hash(firstPdf), hash(secondPdf)])
    assert.deepEqual(docs.map(row => row.created_at), [2, null])
    assert.equal(db.prepare("SELECT count(*) AS count FROM volunteer_email_outbox WHERE event_key='old-event'").get().count, 0)
  })
})

test('owner-approved detached SQLite produces a dated scoped handoff and recovers documents and corrected hours', async t => {
  const { dir, backupDir, environment, privateKey, run, database } = scheduledFixture(t, {
    createFixture: historyFixture, copyRawSource: false,
  })
  const original = readFileSync(join(dir, 'source.sqlite'))
  const filename = `source-${snapshotDay}.sqlite`
  const prepare = () => run('prepare-backup-source', 'source.sqlite', [backupDir], 'food-bank', 'owner', dir, snapshotDay)
  const prepared = prepare()
  assert.equal(prepared.filename, filename)
  assert.equal(prepared.rows.volunteer_document_versions, 2)
  assert.equal(prepared.rows.volunteer_hours_decisions, 2)
  const scopedPath = join(backupDir, filename)
  assert.equal(statSync(backupDir).mode & 0o777, 0o700)
  assert.equal(statSync(scopedPath).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(backupDir).sort(), ['recipient.pem', filename])
  assert.deepEqual(readFileSync(join(dir, 'source.sqlite')), original)
  const first = readFileSync(scopedPath)
  failure(prepare, /EEXIST/)
  assert.deepEqual(readFileSync(scopedPath), first)
  const staged = new DatabaseSync(scopedPath, { readOnly: true })
  try {
    assert.deepEqual(staged.prepare('SELECT name FROM sqlite_schema').all().map(row => row.name), ['ovelle_scheduled_source'])
    const row = staged.prepare('SELECT utc_date, archive FROM ovelle_scheduled_source').get()
    assert.equal(row.utc_date, snapshotDay)
    const payload = Buffer.from(row.archive).toString('utf8')
    for (const excluded of ['other-private-assignment', 'Private Out-of-Scope Person', 'private-owner@example.test',
      'reviewer@example.test', 'd'.repeat(64), 'Private Gift', 'old-event']) assert.equal(payload.includes(excluded), false)
    const { data } = JSON.parse(payload)
    assert.deepEqual(data.records.volunteer_hours_decisions.map(row => row[5]), [180, 165])
    assert.equal(data.records.volunteer_document_versions.length, 2)
  } finally {
    staged.close()
  }
  const storage = s3Fixture()
  const result = await runScheduledBackup(backupDir, snapshotDay, { environment, ...storage })
  assert.equal(result.rows.volunteer_hours_decisions, 2)
  assert.deepEqual(storage.attempts, ['PUT', 'GET'])
  const [object] = storage.objects.values()
  for (const text of ['Fictional Volunteer', firstPdf, secondPdf]) assert.equal(object.bytes.includes(text), false)
  writeFileSync(join(dir, 'scoped-backup.ovelle'), object.bytes, { mode: 0o600 })
  writeFileSync(join(dir, 'recipient-private.pem'), privateKey, { mode: 0o600 })
  run('unlock-backup', 'scoped-backup.ovelle', ['recipient-private.pem'])
  const preview = run('preview', 'target.sqlite')
  assert.equal(preview.ready, true)
  assert.equal(run('restore', 'target.sqlite', ['scoped-restored.sqlite', preview.planSha256]).restored, true)
  database('scoped-restored.sqlite', db => {
    assert.equal(db.prepare("SELECT approved_minutes FROM volunteer_hours_decisions WHERE submission_id='service-hours' ORDER BY rowid DESC LIMIT 1").get().approved_minutes, 165)
    assert.deepEqual(db.prepare('SELECT content_sha256 FROM volunteer_document_versions ORDER BY version_number').all().map(row => row.content_sha256),
      [hash(firstPdf), hash(secondPdf)])
    assert.equal(db.prepare('SELECT count(*) AS total FROM volunteer_email_outbox').get().total, 0)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  })
})

test('the scoped handoff rejects unauthorized, mutable, corrupt or mismatched source data', async t => {
  const { dir, backupDir, environment, run, database } = scheduledFixture(t, { copyRawSource: false })
  const filename = `source-${snapshotDay}.sqlite`
  const prepare = (owner = 'owner', day = snapshotDay, destination = backupDir) =>
    run('prepare-backup-source', 'source.sqlite', [destination], 'food-bank', owner, dir, day)
  const sourcePath = join(dir, 'source.sqlite')
  const original = readFileSync(sourcePath)
  failure(() => prepare('other-owner'), /organization and active owner/)
  failure(() => prepare('owner', '2026-02-30'), /valid UTC snapshot date/)
  failure(() => prepare('owner', snapshotDay, dir), /separate private directory/)
  symlinkSync(dir, join(dir, 'source-directory-alias'))
  failure(() => prepare('owner', snapshotDay, join(dir, 'source-directory-alias')), /separate private directory/)
  symlinkSync(sourcePath, join(dir, 'source-alias.sqlite'))
  failure(() => run('prepare-backup-source', 'source-alias.sqlite', [backupDir], 'food-bank', 'owner', dir, snapshotDay), /ELOOP/)
  symlinkSync(sourcePath, join(backupDir, filename))
  failure(prepare, /EEXIST/)
  assert.deepEqual(readFileSync(sourcePath), original)
  rmSync(join(backupDir, filename))
  chmodSync(backupDir, 0o750)
  failure(prepare, /must be owned by the operator and private/)
  chmodSync(backupDir, 0o700)
  writeFileSync(join(dir, 'source.sqlite-wal'), 'fixture sidecar', { mode: 0o600 })
  failure(prepare, /detached source/)
  rmSync(join(dir, 'source.sqlite-wal'))
  writeFileSync(join(dir, 'wal-input.sqlite'), original, { mode: 0o600 })
  database('wal-input.sqlite', db => assert.equal(db.prepare('PRAGMA journal_mode=WAL').get().journal_mode, 'wal'))
  failure(() => run('prepare-backup-source', 'wal-input.sqlite', [backupDir], 'food-bank', 'owner', dir, snapshotDay), /detached rollback-journal SQLite copy/)
  assert.equal(existsSync(join(dir, 'wal-input.sqlite-wal')), false)
  assert.equal(existsSync(join(dir, 'wal-input.sqlite-shm')), false)
  assert.deepEqual(readdirSync(backupDir), ['recipient.pem'])
  prepare()
  const forbidRequest = () => assert.fail('Rejected backup reached the network.')
  const options = { environment, request: forbidRequest, requestHandler: { handle: forbidRequest } }
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options, environment: { ...environment, OVELLE_BACKUP_ORGANIZATION: 'other-org' },
  }), /organization, owner or format mismatch/)
  const db = new DatabaseSync(join(backupDir, filename))
  try {
    db.prepare("UPDATE ovelle_scheduled_source SET utc_date='2026-12-04'").run()
    await assert.rejects(runScheduledBackup(backupDir, snapshotDay, options), /does not match the UTC date/)
    const payload = JSON.parse(Buffer.from(db.prepare('SELECT archive FROM ovelle_scheduled_source').get().archive).toString('utf8'))
    payload.data.records.programs[0][2] = 'Tampered title'
    db.prepare('UPDATE ovelle_scheduled_source SET utc_date=?, archive=?').run(snapshotDay, Buffer.from(JSON.stringify(payload)))
    await assert.rejects(runScheduledBackup(backupDir, snapshotDay, options), /snapshot integrity/)
  } finally { db.close() }
})

test('scheduled backup signs its create-only upload and readback with temporary R2 credentials', async t => {
  const { backupDir, environment } = scheduledFixture(t)
  const sessionToken = 'fixture-session-token'
  const storage = s3Fixture(sessionToken)
  const options = {
    ...storage, environment: { ...environment, OVELLE_BACKUP_R2_SESSION_TOKEN: sessionToken },
  }
  const result = await runScheduledBackup(backupDir, snapshotDay, options)
  assert.deepEqual(storage.attempts, ['PUT', 'GET'])
  assert.equal(result.reused, false)
  assert.equal(JSON.stringify(result).includes(sessionToken), false)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options,
    requestHandler: { async handle() { throw new Error(`Synthetic provider failure with fixture-secret-key and ${sessionToken}`) } },
  }), { message: 'Could not verify a retained encrypted backup. Retry the same snapshot date.' })
})

test('scheduled backup refuses missing configuration, unsafe sources or public destinations before upload', async t => {
  const { backupDir, environment } = scheduledFixture(t)
  const forbidRequest = () => assert.fail('Rejected backup reached the network.')
  const options = { environment, request: forbidRequest, requestHandler: { handle: forbidRequest } }
  await assert.rejects(runScheduledBackup(backupDir, '2026-02-30', options), /valid UTC snapshot date/)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, { ...options, environment: {} }), /configured organization/i)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options, environment: { ...environment, OVELLE_BACKUP_R2_BUCKET: 'ovelle-storage-production' },
  }), /private R2 bucket/)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options, environment: { ...environment, OVELLE_BACKUP_R2_SECRET_ACCESS_KEY: '' },
  }), /bucket-only credentials/)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options, environment: { ...environment, OVELLE_BACKUP_OWNER: 'other-owner' },
  }), /organization and active owner/)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options, environment: { ...environment, OVELLE_BACKUP_PUBLIC_KEY_SHA256: 'f'.repeat(64) },
  }), /pinned file digest/)
  const sidecar = join(backupDir, `source-${snapshotDay}.sqlite-wal`)
  writeFileSync(sidecar, 'fixture sidecar', { mode: 0o600 })
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, options), /detached source/)
  rmSync(sidecar)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options, request: async () => new Response(null, { status: 200 }),
  }), /did not deny anonymous/)
  assert.deepEqual(readdirSync(backupDir).sort(), ['recipient.pem', `source-${snapshotDay}.sqlite`])
})

test('scheduled backup preserves the first retained object and detects mismatched or tampered readback', async t => {
  const { backupDir, environment } = scheduledFixture(t)
  const storage = s3Fixture()
  const options = { environment, ...storage }
  assert.equal((await runScheduledBackup(backupDir, snapshotDay, options)).reused, false)
  const [object] = storage.objects.values()
  const before = hash(object.bytes)
  const db = new DatabaseSync(join(backupDir, `source-${snapshotDay}.sqlite`))
  try {
    db.exec("UPDATE programs SET name='Changed source' WHERE id='pantry'")
    await assert.rejects(runScheduledBackup(backupDir, snapshotDay, options), /differs from the scheduled snapshot/)
    assert.equal(hash(object.bytes), before)
    db.exec("UPDATE programs SET name='Pantry' WHERE id='pantry'")
  } finally {
    db.close()
  }
  object.bytes[object.bytes.length - 1] ^= 1
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, options), /encrypted readback integrity/)
  assert.equal(storage.objects.size, 1)
})

function pagedFixture({ database, backupDir }, { pinChanges, pageChange, events = [] } = {}) {
  const publicPem = readFileSync(join(backupDir, 'recipient.pem'))
  // Independent derivation from the enrolled public bytes, not the file pin.
  const enrollmentKey = hash(createPublicKey(publicPem).export({ type: 'spki', format: 'der' }))
  const scope = { organizationId: 'food-bank', ownerAccountId: 'owner', recipientKeySha256: enrollmentKey }
  function current() {
    return database('source.sqlite', db => db.prepare(`SELECT o.owner_account_id AS ownerAccountId,e.epoch
      FROM organizations o JOIN organization_recovery_epochs e ON e.organization_id=o.id
      JOIN accounts a ON a.id=o.owner_account_id AND a.disabled_at IS NULL
      JOIN organization_memberships m ON m.organization_id=o.id AND m.account_id=a.id
        AND m.preset='admin' AND m.state='active'
      WHERE o.id=?`).get(scope.organizationId))
  }
  function requireCurrent(pin) {
    const row = current()
    if (row?.ownerAccountId !== pin.ownerAccountId || row.epoch !== pin.epoch) throw new Error('Fixture live recovery pin changed.')
  }
  return {
    async open(requested) {
      events.push('open')
      assert.deepEqual(requested, scope)
      return { id: 'fictional-grant', ...scope, ...current(), ...pinChanges }
    },
    async readPage(pin, table, cursor) {
      events.push(`page:${table}`)
      requireCurrent(pin)
      const spec = recoverySchemas.get(recoveryFormat).find(item => item.name === table)
      const sequence = database('source.sqlite', db => db.prepare(
        `SELECT CAST(rowid AS TEXT) AS paging_rowid,${spec.columns.join(',')} FROM ${table}
         WHERE ${spec.where} ORDER BY ${spec.order}`,
      ).all({ $organization: pin.organizationId }))
      const keyFor = row => spec.order === 'rowid' ? [row.paging_rowid] : spec.key.map(key => row[key])
      const after = cursor ? sequence.findIndex(row => JSON.stringify(keyFor(row)) === JSON.stringify(cursor.key)) : -1
      if (cursor) assert.ok(after >= 0)
      const row = sequence[after + 1]
      const rows = row ? [spec.columns.map(column => column === 'content' ? Buffer.from(row[column]).toString('base64') : row[column])] : []
      const next = row ? { table, grant: pin, key: keyFor(row) } : null
      const page = { rows, next, encodedBytes: Buffer.byteLength(JSON.stringify(rows)) }
      return pageChange ? pageChange(page, table, cursor) : page
    },
    async requireCurrent(pin) {
      events.push('final')
      requireCurrent(pin)
    },
  }
}

test('scheduled paged source seals in memory, checks the live pin immediately before the write, and restores two PDFs and 165 minutes', async t => {
  const fixture = scheduledFixture(t, { createFixture: historyFixture, copyRawSource: false })
  const { dir, backupDir, environment, privateKey, run, database } = fixture
  const title = "Pantry \"quoted\" \\ tabs\t newlines\n control\u0001 \u6f22\u5b57 \ud83c\udf63"
  for (const filename of ['source.sqlite', 'target.sqlite']) {
    database(filename, db => db.prepare("UPDATE programs SET name=? WHERE id='pantry'").run(title))
  }
  const events = []
  const source = pagedFixture(fixture, { events })
  const storage = s3Fixture()
  const options = {
    source, environment,
    async request(url, init) {
      events.push('anonymous')
      return storage.request(url, init)
    },
    requestHandler: { async handle(request) {
      events.push(request.method)
      if (request.method === 'PUT') assert.deepEqual(readdirSync(backupDir), ['recipient.pem'])
      return storage.requestHandler.handle(request)
    } },
  }
  const result = await runScheduledBackup(backupDir, snapshotDay, options)
  assert.deepEqual(events.slice(-6), ['anonymous', 'final', 'PUT', 'GET', 'anonymous', 'anonymous'])
  assert.deepEqual(storage.attempts, ['PUT', 'GET'])
  assert.deepEqual(readdirSync(backupDir), ['recipient.pem'])
  assert.equal(result.rows.volunteer_hours_decisions, 2)
  assert.equal(result.rows.volunteer_document_versions, 2)
  const [object] = storage.objects.values()
  assert.equal(hash(object.bytes), result.encryptedSha256)
  for (const value of ['Fictional Volunteer', firstPdf, secondPdf]) assert.equal(object.bytes.includes(value), false)

  writeFileSync(join(dir, 'paged.ovelle'), object.bytes, { mode: 0o600 })
  writeFileSync(join(dir, 'recipient-private.pem'), privateKey, { mode: 0o600 })
  run('unlock-backup', 'paged.ovelle', ['recipient-private.pem'])
  const decrypted = readFileSync(join(dir, 'backup.json'), 'utf8')
  assert.equal(JSON.parse(decrypted).data.records.programs[0][2], title)
  for (const excluded of ['other-private-assignment', 'Private Out-of-Scope Person', 'private-owner@example.test',
    'reviewer@example.test', 'd'.repeat(64), 'Private Gift', 'old-event']) assert.equal(decrypted.includes(excluded), false)
  const preview = run('preview', 'target.sqlite')
  assert.equal(preview.ready, true)
  assert.equal(run('restore', 'target.sqlite', ['paged-restored.sqlite', preview.planSha256]).restored, true)
  database('paged-restored.sqlite', db => {
    assert.deepEqual(db.prepare("SELECT approved_minutes FROM volunteer_hours_decisions WHERE submission_id='service-hours' ORDER BY rowid")
      .all().map(row => row.approved_minutes), [180, 165])
    assert.deepEqual(db.prepare('SELECT content FROM volunteer_document_versions ORDER BY version_number').all().map(row => hash(row.content)),
      [hash(firstPdf), hash(secondPdf)])
    assert.equal(db.prepare("SELECT count(*) AS total FROM volunteer_assignments WHERE organization_id='other-org'").get().total, 0)
    for (const table of ['volunteer_email_outbox', 'volunteer_scheduled_email_outbox', 'volunteer_placement_notices']) {
      assert.equal(db.prepare(`SELECT count(*) AS total FROM ${table}`).get().total, 0)
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  })
})

test('paged backup rejects the wrong enrolled key, current owner or tenant before reading or writing storage', async t => {
  const fixture = scheduledFixture(t, { copyRawSource: false })
  const { backupDir, environment, database } = fixture
  for (const pinChanges of [
    { recipientKeySha256: environment.OVELLE_BACKUP_PUBLIC_KEY_SHA256 },
    { ownerAccountId: 'other-owner' },
    { organizationId: 'other-org' },
  ]) {
    const events = []
    const storage = s3Fixture()
    await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
      ...storage, environment, source: pagedFixture(fixture, { pinChanges, events }),
    }), /expected organization, owner and enrolled public key/)
    assert.deepEqual(events, ['open'])
    assert.deepEqual(storage.attempts, [])
    assert.deepEqual(storage.privacyChecks, [])
  }
  database('source.sqlite', db => db.exec(`
    INSERT INTO organization_memberships(id,organization_id,account_id,preset) VALUES('new-owner','food-bank','other-owner','admin');
    UPDATE organizations SET owner_account_id='other-owner',version=version+1 WHERE id='food-bank';
  `))
  const storage = s3Fixture()
  const events = []
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...storage, environment, source: pagedFixture(fixture, { events }),
  }), /expected organization, owner and enrolled public key/)
  assert.deepEqual(events, ['open'])
  assert.deepEqual(storage.attempts, [])
  assert.deepEqual(readdirSync(backupDir), ['recipient.pem'])
})

test('paged backup fails before storage on incorrect cursors, bytes, tenant, or recovery records', async t => {
  const fixture = scheduledFixture(t, { copyRawSource: false })
  const { backupDir, environment } = fixture
  const withRows = (page, rows) => ({ ...page, rows, encodedBytes: Buffer.byteLength(JSON.stringify(rows)) })
  const forPrograms = transform => (page, table, cursor) => table === 'programs' ? transform(page, cursor) : page
  const scenarios = [
    [forPrograms((page, cursor) => cursor ? { rows: [[cursor.key[0], 'food-bank', 'Stuck', 1, null]],
      next: cursor, encodedBytes: Buffer.byteLength(JSON.stringify([[cursor.key[0], 'food-bank', 'Stuck', 1, null]])) } : page), /non-advancing cursor/],
    [forPrograms(page => ({ ...page, encodedBytes: recoveryCapturePageBytes + 1 })), /oversized page/],
    [forPrograms(page => ({ ...page, encodedBytes: page.encodedBytes + 1 })), /bytes do not match/],
    [forPrograms(page => page.rows.length ? withRows(page, [[page.rows[0][0], 'other-org', ...page.rows[0].slice(2)]]) : page), /outside the requested organization/],
    [(page, table) => table === 'volunteer_document_versions' && page.rows.length
      ? withRows(page, page.rows.map(row => { row[8] = Buffer.from('different fictional document').toString('base64'); return row })) : page, /document integrity check/],
  ]
  for (const [pageChange, error] of scenarios) {
    const storage = s3Fixture()
    await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
      ...storage, environment, source: pagedFixture(fixture, { pageChange }),
    }), error)
    assert.deepEqual(storage.attempts, [])
    assert.deepEqual(storage.privacyChecks, [])
  }
  assert.deepEqual(readdirSync(backupDir), ['recipient.pem'])
})

test('paged backup refuses the conditional write when the final live primary pin changes', async t => {
  const fixture = scheduledFixture(t, { copyRawSource: false })
  const { backupDir, environment, database } = fixture
  const storage = s3Fixture()
  const events = []
  const source = pagedFixture(fixture, { events })
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...storage, environment, source,
    async request(url, init) {
      const response = await storage.request(url, init)
      if (storage.privacyChecks.length === 2) {
        database('source.sqlite', db => db.exec("UPDATE programs SET name='In-scope late edit' WHERE id='pantry'"))
      }
      return response
    },
  }), /live recovery pin changed/)
  assert.equal(events.at(-1), 'final')
  assert.equal(storage.privacyChecks.length, 2)
  assert.deepEqual(storage.attempts, [])
  assert.equal(storage.objects.size, 0)
  assert.deepEqual(readdirSync(backupDir), ['recipient.pem'])
})

test('paged backup bounds both cumulative V2 bytes and per-table rows before opening storage', async t => {
  const fixture = scheduledFixture(t, { copyRawSource: false })
  const { backupDir, environment } = fixture
  const cases = [
    { title: 'x'.repeat(9 * 1024 * 1024), count: 1, error: /exceeds 64 MiB/, pages: 8 },
    { title: 'Fixture', count: recoveryCapturePageRows, error: /per-table row limit/, pages: Math.floor(maximumRecoveryRowsPerTable / recoveryCapturePageRows) + 1 },
  ]
  for (const { title, count, error, pages } of cases) {
    const storage = s3Fixture()
    const { open } = pagedFixture(fixture)
    let seen = 0
    let sequence = 0
    const firstId = 'item-0000000'
    const singleRowSize = Buffer.byteLength(JSON.stringify([firstId, 'food-bank', title, 1, null]))
    await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
      ...storage, environment,
      source: {
        open,
        async readPage(pin, table) {
          assert.equal(table, 'programs')
          seen++
          assert.ok(seen <= pages)
          const rows = Array.from({ length: count }, () =>
            [`item-${String(sequence++).padStart(7, '0')}`, 'food-bank', title, 1, null])
          return {
            rows, next: { table, grant: pin, key: [rows.at(-1)[0]] },
            encodedBytes: 2 + count * singleRowSize + count - 1,
          }
        },
        async requireCurrent() { assert.fail('Rejected assembly reached the final pin check.') },
      },
    }), error)
    assert.equal(seen, pages)
    assert.deepEqual(storage.attempts, [])
    assert.deepEqual(storage.privacyChecks, [])
  }
  assert.deepEqual(readdirSync(backupDir), ['recipient.pem'])
})
