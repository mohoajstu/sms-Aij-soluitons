import {
  Bytes, collection, doc, getDocFromServer, getDocsFromServer, onSnapshot, query, serverTimestamp, where, writeBatch,
} from 'firebase/firestore'
import { auth, firestore } from '../../firebase'
import { validateFields } from './absenceFields'

const REQUESTS = 'staffAbsenceRequests'
const REVIEWERS = ['ghazala.choudhary', 'kiran.elahi', 'nadia.mirza', 'wala.omorri']
  .map((name) => name + '@tarbiyahlearning.ca')
const CHUNK = 512 * 1024
export const MAX_BYTES = 9 * CHUNK
const TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

export class AbsenceError extends Error {}
const entry = (snapshot) => ({ id: snapshot.id, ...snapshot.data() })
const sizeOf = (files) => files.reduce((sum, file) => sum + file.size, 0)
const reviewersFor = (division) => division === 'ECE' ? REVIEWERS : REVIEWERS.slice(0, 3)
const partRef = (ref, index) => doc(ref, 'attachments', String(index))

async function readBytes(ref, total, attachmentRevision) {
  const parts = await Promise.all(Array.from({ length: Math.ceil(total / CHUNK) }, (_, index) =>
    getDocFromServer(partRef(ref, index))))
  const result = new Uint8Array(total)
  parts.forEach((part, index) => {
    const stored = part.data()
    const bytes = stored?.bytes?.toUint8Array()
    if (stored?.revision !== attachmentRevision || bytes?.length !== Math.min(CHUNK, total - index * CHUNK)) {
      throw new AbsenceError('This attachment changed. Reopen the request and try again.')
    }
    result.set(bytes, index * CHUNK)
  })
  return result
}

async function prepareFile({ file, category }) {
  const name = file.name
  const extension = name.split('.').pop().toLowerCase()
  const type = TYPES[extension]
  if (!type || !/^[^/\\\p{Cc}]{1,150}$/u.test(name)) throw new AbsenceError('Choose a PDF or DOCX file with a valid name.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const signature = [...bytes.subarray(0, 5)].join(',')
  if (extension === 'pdf' ? signature !== '37,80,68,70,45' : !signature.startsWith('80,75,3,4,')) {
    throw new AbsenceError('Choose a valid PDF or DOCX file.')
  }
  return { name, category, type, bytes, size: bytes.length }
}

function reviewQuery(requests, email, isAdmin) {
  // Firestore verifies the protected admin role independently of the UI.
  return query(requests, isAdmin
    ? where('status', 'in', ['pending', 'approved', 'declined'])
    : where('reviewerEmails', 'array-contains', email))
}

function reviewLists(snapshot, user, email) {
  const requests = snapshot.docs.map(entry).map(item => ({
    ...item, isOwn: item.uid === user.uid || item.email === email,
  }))
  return {
    inbox: requests.filter(item => item.status === 'pending'),
    history: requests.filter(item => ['approved', 'declined'].includes(item.status)),
  }
}

export function watchPendingApprovals(isAdmin, onChange, onError) {
  const user = auth.currentUser
  const email = user?.email?.toLowerCase()
  if (!user || (!isAdmin && !REVIEWERS.includes(email))) return () => {}
  return onSnapshot(reviewQuery(collection(firestore, REQUESTS), email, isAdmin),
    { includeMetadataChanges: true },
    (snapshot) => {
      if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites) {
        onChange(reviewLists(snapshot, user, email))
      }
    }, onError)
}

export async function request(action, payload = {}) {
  const user = auth.currentUser
  if (!user) throw new AbsenceError('Your session has ended. Sign in again to use absence requests.')
  const email = user.email?.toLowerCase() || ''
  const requests = collection(firestore, REQUESTS)
  const reviewer = payload.isAdmin === true || REVIEWERS.includes(email)
  if (action === 'list') {
    const token = await user.getIdTokenResult()
    const accessMessage = 'Your account doesn’t have access to absence requests. Ask the school office to check your staff access.'
    if (!user.emailVerified || token.claims.actAsSession) throw new AbsenceError(accessMessage)
    const [own, assigned] = await Promise.all([
      getDocsFromServer(query(requests, where('uid', '==', user.uid))),
      reviewer ? getDocsFromServer(reviewQuery(requests, email, payload.isAdmin)) : null,
    ]).catch((error) => {
      if (error.code === 'permission-denied') throw new AbsenceError(accessMessage)
      throw error
    })
    return {
      mine: own.docs.map(entry), reviewer,
      ...(assigned ? reviewLists(assigned, user, email) : { inbox: [], history: [] }),
    }
  }

  const { id, revision, index } = payload
  const ref = doc(requests, id)
  if (action === 'download') {
    const record = (await getDocFromServer(ref)).data()
    const file = record?.attachments[index]
    if (!file || record.revision !== revision) throw new AbsenceError('Reopen the latest version of the request before downloading.')
    const total = sizeOf(record.attachments)
    const bytes = await readBytes(ref, total, record.attachmentRevision)
    const offset = sizeOf(record.attachments.slice(0, index))
    return { ...file, bytes: bytes.slice(offset, offset + file.size) }
  }

  const batch = writeBatch(firestore)
  if (action === 'decide') {
    const previous = (await getDocFromServer(ref)).data()
    if (previous?.status === payload.status && previous.revision === revision + 1 && previous.decidedBy === email) {
      return { id, ...previous }
    }
    if (previous?.status !== 'pending' || previous.revision !== revision) {
      throw new AbsenceError('This request changed. Refresh requests to check its latest status.')
    }
    const changes = { status: payload.status, revision: revision + 1, decidedBy: email, decidedAt: serverTimestamp() }
    batch.update(ref, changes)
    await batch.commit()
    return { id, ...previous, ...changes, decidedAt: new Date().toISOString() }
  }

  const submitted = action === 'submit'
  let fields
  try { fields = validateFields(payload.fields, submitted) } catch (error) { throw new AbsenceError(error.message) }
  const previous = payload.draft
  const existing = previous.attachments
  const keep = payload.keep.map((position) => existing[position])
  if (keep.length + payload.files.length > 5 ||
      sizeOf(keep) + payload.files.reduce((sum, item) => sum + item.file.size, 0) > MAX_BYTES) {
    throw new AbsenceError('Choose up to five PDF or DOCX files totaling 4.5 MB or less.')
  }
  const newFiles = await Promise.all(payload.files.map(prepareFile))
  const attachments = [...keep, ...newFiles.map(({ bytes, ...file }) => file)]
  const changedFiles = keep.length !== existing.length || newFiles.length > 0
  const attachmentRevision = changedFiles ? revision + 1 : (previous.attachmentRevision || 0)
  const previousSize = sizeOf(existing)
  const attachmentBytes = sizeOf(attachments)
  if (changedFiles) {
    const packed = new Uint8Array(attachmentBytes)
    const oldBytes = keep.length ? await readBytes(ref, previousSize, previous.attachmentRevision) : null
    let offset = 0
    payload.keep.forEach((position) => {
      const start = sizeOf(existing.slice(0, position))
      const end = start + existing[position].size
      packed.set(oldBytes.subarray(start, end), offset)
      offset += end - start
    })
    for (const { bytes } of newFiles) {
      packed.set(bytes, offset)
      offset += bytes.length
    }
    const newParts = Math.ceil(attachmentBytes / CHUNK)
    for (let part = 0; part < newParts; part++) {
      batch.set(partRef(ref, part), {
        bytes: Bytes.fromUint8Array(packed.slice(part * CHUNK, (part + 1) * CHUNK)), revision: attachmentRevision,
      })
    }
    for (let part = newParts; part < Math.ceil(previousSize / CHUNK); part++) batch.delete(partRef(ref, part))
  }
  const record = {
    uid: user.uid, email, fields, attachments, attachmentBytes, attachmentRevision, revision: revision + 1,
    status: submitted ? 'pending' : 'draft', updatedAt: serverTimestamp(),
    reviewerEmails: submitted ? reviewersFor(fields.division) : [],
  }
  batch.set(ref, record)
  await batch.commit()
  return { id, ...record, updatedAt: new Date().toISOString() }
}
