const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { createHandler, validateFields, parseFiles, reviewersFor } = require('./staffAbsence')

const fields = {
  name: 'Test Staff', gradeRole: 'Grade 1', division: 'ECE', reason: 'PD',
  startDate: '2026-12-15', duration: 'Full Day', supplyRequired: 'No',
}
const PDF = { name: 'lesson.pdf', data: Buffer.from('%PDF-example').toString('base64') }

function fixture(mailEnabled = true) {
  const data = new Map()
  const doc = (key) => ({
    key, get: async () => snap(key),
    collection: (name) => ({ doc: (id) => doc(key + '/' + name + '/' + id) }),
  })
  const snap = (key) => ({ id: key.split('/').at(-1), data: () => data.get(key) })
  const db = {
    collection: (name) => ({
      doc: (id) => doc(name + '/' + id),
      where: (field, _, value) => ({
        get: async () => ({ docs: [...data.keys()].filter((key) => key.split('/').length === 2 &&
          key.startsWith(name + '/') && data.get(key)[field] === value).map(snap) }),
      }),
    }),
    runTransaction: async (operation) => {
      const writes = []
      const result = await operation({
        get: (ref) => ref.get(),
        set: (ref, value) => writes.push(() => data.set(ref.key, value)),
        create: (ref, value) => writes.push(() => {
          assert.equal(data.has(ref.key), false)
          data.set(ref.key, value)
        }),
        update: (ref, value) => writes.push(() => data.set(ref.key, { ...data.get(ref.key), ...value })),
        delete: (ref) => writes.push(() => data.delete(ref.key)),
      })
      writes.forEach((write) => write())
      return result
    },
  }
  const requester = 'teacher@example.com'
  const handler = createHandler({
    admin: {
      auth: () => ({ verifyIdToken: async (token) => ({
        email: token, uid: token, email_verified: !token.startsWith('unverified'),
      }) }),
      firestore: () => db,
    },
    staffEmails: [requester, 'unverified@example.com'],
    mailEnabled,
  })
  async function call(email, body) {
    const res = {
      code: 200, set() {}, status(code) { this.code = code; return this },
      json(result) { this.body = result },
    }
    await handler({ method: 'POST', headers: { authorization: 'Bearer ' + email }, body }, res)
    return { code: res.code, body: res.body }
  }
  return { data, call, requester }
}

test('validates conditional fields, calendar dates and duration', () => {
  assert.equal(validateFields(fields, true).endDate, fields.startDate)
  assert.throws(() => validateFields({ ...fields, multiDay: true, endDate: fields.startDate }, true))
  assert.throws(() => validateFields({ ...fields, startDate: '2026-02-30' }, true))
  assert.throws(() => validateFields({ ...fields, duration: 'Custom Periods' }, true))
  assert.throws(() => validateFields({ ...fields, supplyRequired: 'Yes', method: 'Pre-Arranged by teacher/staff' }, true))
  assert.equal(validateFields({}, false).name, '')
})

test('enforces document signatures and attachment limits', () => {
  assert.equal(parseFiles([PDF])[0].type, 'application/pdf')
  assert.equal(parseFiles([PDF])[0].category, 'classroom')
  assert.throws(() => parseFiles([{ ...PDF, category: 'unknown' }]))
  assert.throws(() => parseFiles([{ ...PDF, name: 'file.docx' }]))
  assert.throws(() => parseFiles([{ ...PDF, name: '../lesson.pdf' }]))
  assert.throws(() => parseFiles(Array(6).fill(PDF)))
})

test('accepts 4.5 MB total and rejects files above the cap', () => {
  const pdf = (size) => {
    const bytes = Buffer.alloc(size)
    bytes.write('%PDF-')
    return { name: 'scan.pdf', data: bytes.toString('base64') }
  }
  const limit = 4.5 * 1024 * 1024
  assert.equal(parseFiles([pdf(limit)])[0].size, limit)
  assert.throws(() => parseFiles([pdf(limit), PDF]), /4.5 MB/)
})

test('drafts are private, submission is atomic and retries queue one email', async () => {
  const { data, call, requester } = fixture()
  const [principal, , , wala] = reviewersFor('ECE')
  const id = randomUUID()
  const saved = await call(requester, { action: 'save', id, revision: 0, fields, files: [{ ...PDF, category: 'supporting' }] })
  assert.equal(saved.body.status, 'draft')
  assert.equal(saved.body.attachments[0].category, 'supporting')
  assert.deepEqual((await call(principal, { action: 'list' })).body.inbox, [])
  assert.equal((await call(principal, { action: 'download', id, revision: 1, index: 0 })).code, 404)
  const submit = { action: 'submit', id, revision: 1, fields, keep: [0] }
  const submitted = await call(requester, submit)
  assert.equal(submitted.body.status, 'pending')
  assert.equal(submitted.body.attachments[0].category, 'supporting')
  assert.equal((await call(requester, submit)).body.status, 'pending')
  assert.deepEqual(data.get('staffAbsenceMail/' + id + '-submitted').to, reviewersFor('ECE'))
  assert.equal((await call(wala, { action: 'download', id, revision: 2, index: 0 })).body.data, PDF.data)
  assert.equal((await call('unrelated@example.com', { action: 'list' })).code, 403)
  assert.equal((await call('unverified@example.com', { action: 'list' })).code, 403)
  const decision = { action: 'decide', id, revision: 2, status: 'approved' }
  assert.equal((await call(principal, decision)).body.status, 'approved')
  assert.equal((await call(principal, decision)).body.status, 'approved')
  assert.equal((await call(wala, { ...decision, status: 'declined' })).code, 409)
  assert.deepEqual(data.get('staffAbsenceMail/' + id + '-decision').to, [requester])
  assert.equal((await call(requester, { action: 'list' })).body.mine[0].status, 'approved')
})

test('non-ECE requests exclude Wala and can be declined', async () => {
  const { call, data, requester } = fixture()
  const [principal, , , wala] = reviewersFor('ECE')
  const id = randomUUID()
  await call(requester, { action: 'submit', id, revision: 0, fields: { ...fields, division: 'Gr. 7-8' } })
  assert.equal(data.get('staffAbsenceMail/' + id + '-submitted').to.length, 3)
  assert.deepEqual((await call(wala, { action: 'list' })).body.inbox, [])
  const decision = { action: 'decide', id, revision: 1, status: 'declined' }
  assert.equal((await call(wala, decision)).code, 404)
  assert.equal((await call(principal, decision)).body.status, 'declined')
  const principalView = (await call(principal, { action: 'list' })).body
  assert.deepEqual(principalView.inbox, [])
  assert.equal(principalView.history[0].status, 'declined')
  assert.deepEqual((await call(wala, { action: 'list' })).body.history, [])
  assert.deepEqual((await call(requester, { action: 'list' })).body.history, [])
})

test('an unconfigured mail service still allows saving a draft', async () => {
  const { call, requester } = fixture(false)
  const id = randomUUID()
  assert.equal((await call(requester, { action: 'save', id, revision: 0, fields })).code, 200)
  assert.equal((await call(requester, { action: 'submit', id, revision: 1, fields })).code, 503)
})

test('an administrator can submit time off for themselves and another reviewer can approve it', async () => {
  const { call, data } = fixture()
  const [principal, deputy] = reviewersFor('ECE')
  const id = randomUUID()
  const submitted = await call(principal, { action: 'submit', id, revision: 0, fields })
  assert.equal(submitted.body.status, 'pending')
  const ownView = await call(principal, { action: 'list' })
  assert.equal(ownView.body.mine[0].id, id)
  assert.deepEqual(ownView.body.inbox, [])
  const decision = { action: 'decide', id, revision: 1, status: 'approved' }
  assert.equal((await call(principal, decision)).code, 404)
  assert.equal((await call(deputy, { action: 'list' })).body.inbox[0].id, id)
  assert.equal((await call(deputy, decision)).body.status, 'approved')
  assert.deepEqual(data.get('staffAbsenceMail/' + id + '-decision').to, [principal])
})
