const REQUESTS = 'staffAbsenceRequests'
const MAIL = 'staffAbsenceMail'
const REVIEWERS = ['ghazala.choudhary', 'kiran.elahi', 'nadia.mirza', 'wala.omorri']
  .map((name) => name + '@tarbiyahlearning.ca')
const LINK = 'https://tlasms.com/#/timekeeping/absence'
// A draft can replace every attachment in one 10 MiB Firestore transaction.
const MAX_BYTES = 4.5 * 1024 * 1024
const CHUNK = 512 * 1024
const TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

const fail = (status, message) => Object.assign(new Error(message), { status })
const reviewersFor = (division) => division === 'ECE' ? REVIEWERS : REVIEWERS.slice(0, 3)
const canReview = (record, email) =>
  record.status !== 'draft' && reviewersFor(record.fields.division).includes(email) && record.email !== email

const choices = {
  division: ['ECE', 'Gr. 3-6', 'Gr. 7-8'],
  reason: ['Sick', 'Family', 'Medical', 'Personal', 'Bereavement', 'PD', 'Unpaid Leave'],
  duration: ['Full Day', 'AM Only', 'PM Only', 'Custom Periods'],
  supplyRequired: ['Yes', 'No'],
  method: ['Admin to find coverage', 'Pre-Arranged by teacher/staff'],
}
const textFields = {
  name: 160, gradeRole: 160, startDate: 10, endDate: 10, customPeriods: 500,
  supplyName: 160, gradeClass: 160, supervision: 1000, entry: 4000, notes: 4000,
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function validateFields(input, submitting) {
  const fields = {}
  for (const [key, max] of Object.entries(textFields)) {
    const value = input?.[key] ?? ''
    if (typeof value !== 'string' || value.length > max) throw fail(400, 'A form field is too long or invalid.')
    fields[key] = value.trim()
  }
  for (const [key, values] of Object.entries(choices)) {
    const value = input?.[key] ?? ''
    if (value !== '' && !values.includes(value)) throw fail(400, 'Select a valid form option.')
    fields[key] = value
  }
  fields.multiDay = input?.multiDay === true
  if (!fields.multiDay) fields.endDate = fields.startDate
  if (fields.duration !== 'Custom Periods') fields.customPeriods = ''
  if (fields.supplyRequired !== 'Yes') fields.method = ''
  if (fields.method !== 'Pre-Arranged by teacher/staff') fields.supplyName = ''

  if (submitting) {
    if (['name', 'gradeRole', 'division', 'reason', 'duration', 'supplyRequired'].some((key) => !fields[key])) {
      throw fail(400, 'Complete the required absence and supply fields.')
    }
    if (!validDate(fields.startDate) || !validDate(fields.endDate) ||
        (fields.multiDay && fields.endDate <= fields.startDate)) {
      throw fail(400, 'Enter a valid date range. A multi-day absence ends after its start date.')
    }
    if ((fields.duration === 'Custom Periods' && !fields.customPeriods) ||
        (fields.supplyRequired === 'Yes' && !fields.method) ||
        (fields.method === 'Pre-Arranged by teacher/staff' && !fields.supplyName)) {
      throw fail(400, 'Complete the selected duration and coverage details.')
    }
  }
  return fields
}

function parseFiles(files) {
  if (!Array.isArray(files) || files.length > 5) throw fail(400, 'Choose up to five attachments.')
  let total = 0
  return files.map((file) => {
    if (typeof file?.name !== 'string' || !/^[^/\\\p{Cc}]{1,150}$/u.test(file.name) ||
        typeof file.data !== 'string' || file.data.length > MAX_BYTES * 4 / 3) {
      throw fail(400, 'An attachment is invalid or exceeds the size limit.')
    }
    const category = file.category ?? 'classroom'
    if (!['classroom', 'supporting'].includes(category)) throw fail(400, 'Invalid attachment category.')
    const extension = file.name.split('.').pop().toLowerCase()
    const bytes = Buffer.from(file.data, 'base64')
    total += bytes.length
    const signature = bytes.subarray(0, 5).toString('hex')
    if (!Object.hasOwn(TYPES, extension) || bytes.toString('base64') !== file.data ||
        (extension === 'pdf' ? signature !== '255044462d' : !signature.startsWith('504b0304'))) {
      throw fail(400, 'Upload PDF or DOCX files only.')
    }
    if (total > MAX_BYTES) throw fail(400, 'Attachments must total 4.5 MB or less.')
    return { name: file.name, category, type: TYPES[extension], size: bytes.length, bytes }
  })
}

function mail(to, subject) {
  return { to, message: { subject, text: subject + '. Sign in to view the request: ' + LINK } }
}

const entry = (doc) => ({ id: doc.id, ...doc.data() })

function createHandler({ admin, staffEmails = [], mailEnabled = false }) {
  const allowed = new Set(staffEmails.map((email) => email.trim().toLowerCase()))
  return async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*')
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    res.set('Cache-Control', 'no-store')
    if (req.method === 'OPTIONS') return res.status(204).send('')
    if (req.method !== 'POST') return res.status(405).json({ message: 'Only POST allowed.' })
    try {
      let identity
      const token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1]
      try { identity = token && await admin.auth().verifyIdToken(token, true) } catch { /* Invalid sign-in */ }
      if (!identity) throw fail(401, 'Sign in again.')
      const email = String(identity.email || '').trim().toLowerCase()
      const reviewer = REVIEWERS.includes(email)
      if (!email || !identity.email_verified || identity.actAsSession ||
          !(reviewer || allowed.has(email) || identity.staffAbsence === true)) {
        throw fail(403, 'Use your verified staff account with absence reporting access.')
      }

      const db = admin.firestore()
      const requests = db.collection(REQUESTS)
      const outbox = db.collection(MAIL)
      const { action, id, revision } = req.body || {}
      if (action === 'list') {
        const [mine, pending, approved, declined] = await Promise.all([
          requests.where('uid', '==', identity.uid).get(),
          ...['pending', 'approved', 'declined'].map((status) =>
            reviewer ? requests.where('status', '==', status).get() : null),
        ])
        const visible = (snapshot) => (snapshot?.docs || []).map(entry).filter((item) => canReview(item, email))
        return res.json({
          mine: mine.docs.map(entry),
          inbox: visible(pending),
          history: [...visible(approved), ...visible(declined)],
          reviewer,
        })
      }
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw fail(400, 'Invalid request.')
      const ref = requests.doc(id)
      const attachments = ref.collection('attachments')
      if (action === 'download') {
        const snap = await ref.get()
        const record = snap.data()
        const index = req.body.index
        if (!record || (record.uid !== identity.uid && !canReview(record, email))) throw fail(404, 'Request unavailable.')
        const file = Number.isInteger(index) && record.attachments[index]
        if (!file || revision !== record.revision) throw fail(409, 'Reload the request before downloading.')
        const chunks = await Promise.all(Array.from({ length: Math.ceil(file.size / CHUNK) }, (_, part) =>
          attachments.doc(file.key + '-' + part).get()))
        const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.data()?.bytes || [])))
        if (bytes.length !== file.size) throw fail(409, 'Reload the request before downloading.')
        return res.json({ name: file.name, type: file.type, data: bytes.toString('base64') })
      }

      if (!['save', 'submit', 'decide'].includes(action) || !Number.isInteger(revision) || revision < 0) {
        throw fail(400, 'Invalid request action or version.')
      }
      if (action !== 'save' && !mailEnabled) throw fail(503, 'Absence email delivery is being configured.')
      const deciding = action === 'decide'
      const submitting = action === 'submit'
      const fields = deciding ? null : validateFields(req.body.fields, submitting)
      const files = deciding ? [] : parseFiles(req.body.files || [])
      const keep = req.body.keep || []
      if (!deciding && (!Array.isArray(keep) || keep.length + files.length > 5 ||
          new Set(keep).size !== keep.length || !keep.every(Number.isInteger))) {
        throw fail(400, 'Choose up to five attachments.')
      }
      const result = await db.runTransaction(async (tx) => {
        const previous = (await tx.get(ref)).data()
        if (deciding) {
          if (!previous || !canReview(previous, email)) throw fail(404, 'Request unavailable.')
          const status = req.body.status
          if (!['approved', 'declined'].includes(status)) throw fail(400, 'Select an approval decision.')
          if (previous.status === status && previous.revision === revision + 1 && previous.decidedBy === email) {
            return { id, ...previous }
          }
          if (previous.status !== 'pending' || previous.revision !== revision) {
            throw fail(409, 'This request has already changed. Reload to see its current status.')
          }
          const decision = { status, decidedBy: email, decidedAt: new Date().toISOString(), revision: revision + 1 }
          tx.update(ref, decision)
          tx.create(outbox.doc(id + '-decision'), mail([previous.email], 'Your absence request was ' + status))
          return { id, ...previous, ...decision }
        }

        if (previous && previous.uid !== identity.uid) throw fail(404, 'Request unavailable.')
        if (submitting && previous?.status === 'pending' && previous.revision === revision + 1) {
          return { id, ...previous }
        }
        if ((previous && previous.status !== 'draft') || (previous?.revision || 0) !== revision) {
          throw fail(409, 'This request changed. Reload before saving.')
        }
        const existing = previous?.attachments || []
        if (keep.some((index) => !existing[index])) throw fail(400, 'Invalid saved attachment.')
        const retained = keep.map((index) => existing[index])
        if (retained.reduce((sum, file) => sum + file.size, 0) +
            files.reduce((sum, file) => sum + file.size, 0) > MAX_BYTES) {
          throw fail(400, 'Attachments must total 4.5 MB or less.')
        }

        existing.forEach((file, index) => {
          if (keep.includes(index)) return
          for (let part = 0; part < Math.ceil(file.size / CHUNK); part++) {
            tx.delete(attachments.doc(file.key + '-' + part))
          }
        })
        files.forEach(({ bytes, ...file }, index) => {
          const key = (revision + 1) + '-' + index
          for (let offset = 0; offset < bytes.length; offset += CHUNK) {
            tx.create(attachments.doc(key + '-' + offset / CHUNK), { bytes: bytes.subarray(offset, offset + CHUNK) })
          }
          retained.push({ ...file, key })
        })
        const now = new Date().toISOString()
        const record = {
          uid: identity.uid, email, fields, attachments: retained, revision: revision + 1,
          status: submitting ? 'pending' : 'draft', updatedAt: now,
          ...(submitting ? { submittedAt: now } : {}),
        }
        tx.set(ref, record)
        if (submitting) {
          tx.create(outbox.doc(id + '-submitted'), mail(reviewersFor(fields.division), 'New staff absence request'))
        }
        return { id, ...record }
      })
      return res.json(result)
    } catch (error) {
      if (!error.status) console.error('Staff absence request failed', error.code || error.name)
      return res.status(error.status || 500).json({ message: error.status ? error.message : 'Could not process the absence request.' })
    }
  }
}

module.exports = { createHandler, reviewersFor, canReview, validateFields, parseFiles }
