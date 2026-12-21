const assert = require('node:assert/strict')
const { initializeApp, deleteApp } = require('firebase/app')
const {
  Bytes, collection, connectFirestoreEmulator, doc, getDocFromServer, getDocsFromServer,
  getFirestore, query, serverTimestamp, terminate, where, writeBatch,
} = require('firebase/firestore')

if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) {
  throw new Error('Run this test against the local Firestore emulator.')
}
const handles = []
function client(uid, email, claims = {}) {
  const app = initializeApp({ projectId: 'demo-sms-absence' }, uid)
  const db = getFirestore(app)
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':')
  connectFirestoreEmulator(db, host, Number(port), {
    mockUserToken: { sub: uid, email, email_verified: true, ...claims },
  })
  handles.push({ app, db })
  return db
}

async function main() {
  const owner = client('owner', 'teacher@example.com')
  const outsider = client('outsider', 'other@example.com')
  const visitor = client('visitor', 'visitor@example.com')
  const adminEmail = 'admin@example.com'
  const admin = client('admin', adminEmail)
  const principalEmail = 'ghazala.choudhary@tarbiyahlearning.ca'
  const principal = client('principal', principalEmail)
  const wala = client('wala', 'wala.omorri@tarbiyahlearning.ca')
  const reviewers = [principalEmail, 'kiran.elahi@tarbiyahlearning.ca', 'nadia.mirza@tarbiyahlearning.ca']
  const roles = [
    [adminEmail, 'admin'],
    ['teacher@example.com', 'teacher'], ['other@example.com', 'staff'],
    [principalEmail, 'admin'], ['wala.omorri@tarbiyahlearning.ca', 'faculty'],
  ]
  for (const [email, role] of roles) {
    const endpoint = 'http://' + process.env.FIRESTORE_EMULATOR_HOST +
      '/v1/projects/demo-sms-absence/databases/(default)/documents/staffAbsenceRoles/' + encodeURIComponent(email)
    const response = await fetch(endpoint, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { role: { stringValue: role } } }),
    })
    assert.ok(response.ok, 'Seed emulator role: ' + response.status)
  }
  const path = ['staffAbsenceRequests', 'absence-test']
  const fields = {
    name: 'Test Teacher', gradeRole: 'Grade 4', startDate: '2026-12-21', endDate: '2026-12-21',
    multiDay: false, customPeriods: '', supplyName: '', gradeClass: '', supervision: '', entry: '', notes: '',
    division: 'Gr. 3-6', reason: 'PD', duration: 'Full Day', supplyRequired: 'No', method: '',
  }
  const chunkSize = 512 * 1024
  const attachmentBytes = 9 * chunkSize
  const attachments = [{ name: 'synthetic.pdf', size: attachmentBytes, type: 'application/pdf', category: 'supporting' }]
  const record = {
    uid: 'owner', email: 'teacher@example.com', fields, attachments, attachmentBytes,
    revision: 1, attachmentRevision: 1, status: 'draft', reviewerEmails: [], updatedAt: serverTimestamp(),
  }
  const saveWithParts = async (revision) => {
    const batch = writeBatch(owner)
    batch.set(doc(owner, ...path), { ...record, revision, attachmentRevision: revision })
    for (let part = 0; part < 9; part++) {
      const bytes = new Uint8Array(chunkSize)
      bytes[0] = revision
      batch.set(doc(owner, ...path, 'attachments', String(part)), { bytes: Bytes.fromUint8Array(bytes), revision })
    }
    await batch.commit()
  }
  await saveWithParts(1)
  await saveWithParts(2)
  assert.equal((await getDocFromServer(doc(owner, ...path, 'attachments', '8'))).data().bytes.toUint8Array()[0], 2)
  const ownQuery = query(collection(owner, path[0]), where('uid', '==', 'owner'))
  assert.equal((await getDocsFromServer(ownQuery)).size, 1)
  const assigned = (db, email) => query(collection(db, path[0]), where('reviewerEmails', 'array-contains', email))
  assert.equal((await getDocsFromServer(assigned(principal, principalEmail))).size, 0)
  await assert.rejects(getDocFromServer(doc(principal, ...path)), { code: 'permission-denied' })
  await assert.rejects(getDocFromServer(doc(visitor, ...path)), { code: 'permission-denied' })
  const queue = (db) => query(collection(db, path[0]), where('status', 'in', ['pending', 'approved', 'declined']))
  assert.equal((await getDocsFromServer(queue(admin))).size, 0)
  await assert.rejects(getDocsFromServer(queue(outsider)), { code: 'permission-denied' })
  await assert.rejects(getDocFromServer(doc(admin, ...path, 'attachments', '0')), { code: 'permission-denied' })
  const submit = writeBatch(owner)
  submit.set(doc(owner, ...path), {
    ...record, revision: 3, attachmentRevision: 2, status: 'pending', reviewerEmails: reviewers,
  })
  const missingFile = writeBatch(owner)
  missingFile.set(doc(owner, path[0], 'missing-document'), {
    ...record, status: 'pending', reviewerEmails: reviewers,
  })
  await assert.rejects(missingFile.commit(), { code: 'permission-denied' })
  await submit.commit()
  assert.equal((await getDocsFromServer(assigned(principal, principalEmail))).size, 1)
  assert.equal((await getDocsFromServer(assigned(wala, 'wala.omorri@tarbiyahlearning.ca'))).size, 0)
  for (const db of [wala, outsider]) {
    await assert.rejects(getDocFromServer(doc(db, ...path, 'attachments', '0')), { code: 'permission-denied' })
  }
  assert.equal((await getDocFromServer(doc(principal, ...path, 'attachments', '0'))).data().bytes.toUint8Array()[0], 2)
  const decide = (db, email, revision) => {
    const batch = writeBatch(db)
    batch.update(doc(db, ...path), { status: 'approved', decidedBy: email, decidedAt: serverTimestamp(), revision })
    return batch.commit()
  }
  await assert.rejects(decide(owner, 'teacher@example.com', 4), { code: 'permission-denied' })
  await assert.rejects(decide(wala, 'wala.omorri@tarbiyahlearning.ca', 4), { code: 'permission-denied' })
  assert.equal((await getDocsFromServer(queue(admin))).docs[0].data().status, 'pending')
  assert.equal((await getDocFromServer(doc(admin, ...path, 'attachments', '0'))).data().revision, 2)
  await decide(admin, adminEmail, 4)
  await assert.rejects(decide(principal, principalEmail, 5), { code: 'permission-denied' })
  assert.equal((await getDocsFromServer(ownQuery)).docs[0].data().status, 'approved')
  assert.equal((await getDocsFromServer(assigned(principal, principalEmail))).docs[0].data().status, 'approved')
  const directId = 'direct-ece'
  const direct = writeBatch(owner)
  direct.set(doc(owner, path[0], directId), {
    ...record, fields: { ...fields, division: 'ECE' }, status: 'pending',
    reviewerEmails: [...reviewers, 'wala.omorri@tarbiyahlearning.ca'],
  })
  for (let part = 0; part < 9; part++) {
    direct.set(doc(owner, path[0], directId, 'attachments', String(part)), {
      bytes: Bytes.fromUint8Array(new Uint8Array(chunkSize)), revision: 1,
    })
  }
  await direct.commit()
  assert.equal((await getDocsFromServer(assigned(wala, 'wala.omorri@tarbiyahlearning.ca'))).docs[0].id, directId)
  const decline = writeBatch(admin)
  decline.update(doc(admin, path[0], directId), { status: 'declined', decidedBy: adminEmail, decidedAt: serverTimestamp(), revision: 2 })
  await decline.commit()
  assert.deepEqual((await getDocsFromServer(queue(admin))).docs.map(d => d.data().status).sort(), ['approved', 'declined'])
  const selfRef = doc(admin, path[0], 'admin-own')
  const self = writeBatch(admin)
  self.set(selfRef, { ...record, uid: 'admin', email: adminEmail, attachments: [], attachmentBytes: 0,
    attachmentRevision: 0, status: 'pending', reviewerEmails: reviewers })
  await self.commit()
  const selfDecision = writeBatch(admin)
  selfDecision.update(selfRef, { status: 'approved', decidedBy: adminEmail, decidedAt: serverTimestamp(), revision: 2 })
  await assert.rejects(selfDecision.commit(), { code: 'permission-denied' })
  const roleChange = writeBatch(visitor)
  roleChange.set(doc(visitor, 'staffAbsenceRoles', 'visitor@example.com'), { role: 'admin' })
  await assert.rejects(roleChange.commit(), { code: 'permission-denied' })
  const outbox = writeBatch(principal)
  outbox.set(doc(principal, 'staffAbsenceMail', 'client-mail'), { to: ['teacher@example.com'] })
  await assert.rejects(outbox.commit(), { code: 'permission-denied' })
  console.log('Firestore emulator verified staff draft, 4.5 MB replacement, submission, scoped reviewer query, attachment read, approval history, and server-only mail writes.')
}

main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(async () => {
  await Promise.all(handles.map(async ({ app, db }) => { await terminate(db); await deleteApp(app) }))
})
