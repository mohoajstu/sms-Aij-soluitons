// READ-ONLY. Lists every report card record for the named students and shows
// which school year / term the app files each one under, so a "missing"
// report can be found (or shown to be missing from the database).
//
//   GOOGLE_APPLICATION_CREDENTIALS=/path/to/serviceAccountKey.json \
//     node scripts/findStudentReports.mjs "Yousra Mohamed" "Muhammad Musa"
//
// Nothing is written. Data repairs, if any are needed, are a separate,
// reviewed step based on the records this prints.
import admin from 'firebase-admin'
import { getReportTerm, getReportYear } from '../src/views/ReportCard/utils/reportScope.js'

const names = process.argv.slice(2)
if (names.length === 0) {
  console.error('Usage: node scripts/findStudentReports.mjs "First Last" ["First Last" ...]')
  process.exit(1)
}

admin.initializeApp({ credential: admin.credential.applicationDefault(), projectId: 'tarbiyah-sms' })
const db = admin.firestore()

const words = (text) => `${text || ''}`.toLowerCase().replace(/[-_]/g, ' ').split(/\s+/).filter(Boolean)
const matches = (wanted, text) => {
  const have = words(text)
  return words(wanted).every((word) => have.some((h) => h.startsWith(word)))
}
const when = (value) => {
  const date = value?.toDate?.() || (value ? new Date(value) : null)
  return date && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : '—'
}

const settings = await db.doc('systemSettings/schoolYear').get()
const current = settings.exists ? settings.data() : { label: '2026-2027', startDate: '2026-09-02' }
console.log(`Current school year: ${current.label} (from ${current.startDate})\n`)

const [students, drafts, published] = await Promise.all([
  db.collection('students').get(),
  db.collection('reportCardDrafts').get(),
  db.collection('reportCards').get(),
])

for (const name of names) {
  console.log(`=== ${name} ===`)
  const found = students.docs.filter((s) => {
    const d = s.data()
    return matches(name, d.fullName || `${d.personalInfo?.firstName || ''} ${d.personalInfo?.lastName || ''}`)
  })
  const ids = new Set(found.map((s) => s.id))
  for (const s of found) {
    const d = s.data()
    const notesOen = `${d.schooling?.notes || ''}`.match(/^\s*OEN:\s*(.+)$/im)?.[1] || ''
    console.log(`student ${s.id}: grade now ${d.grade || d.program || '—'}; OEN schooling="${d.schooling?.oen || ''}" ` +
      `personalInfo="${d.personalInfo?.oen || ''}" top="${d.oen || d.OEN || ''}" notes="${notesOen}"`)
  }
  if (found.length === 0) console.log('No student record matches this name.')

  const describe = (kind, snap) => {
    const d = snap.data()
    const record = { ...d, id: snap.id, createdAt: d.createdAt?.toDate?.() || d.createdAt }
    console.log(`  ${kind} ${snap.id}\n` +
      `    type=${d.reportCardType || d.type} filed under ${getReportYear(record, current)} / ${getReportTerm(record)}` +
      ` (schoolYear=${d.schoolYear || '—'}, term=${d.term || '—'})\n` +
      `    teacher=${d.teacherName || d.uid || '—'} status=${d.adminReviewStatus || d.status || '—'}` +
      ` created=${when(d.createdAt)} lastModified=${d.lastModified ? when(d.lastModified) : 'MISSING'}` +
      ` grade=${d.formData?.grade || d.grade || '—'} nextGrade=${d.formData?.nextGrade || '—'} OEN=${d.formData?.OEN || d.formData?.oen || '—'}` +
      ` pdf=${d.finalPdfUrl || d.url ? 'yes' : 'no'}`)
  }
  const byStudent = (snap) => {
    const d = snap.data()
    return ids.has(d.studentId) || ids.has(d.tarbiyahId) || ids.has(d.selectedStudent?.id) ||
      matches(name, d.studentName) || matches(name, d.selectedStudent?.fullName) || matches(name, d.formData?.student)
  }
  const studentDrafts = drafts.docs.filter(byStudent)
  const studentReports = published.docs.filter(byStudent)
  studentDrafts.forEach((snap) => describe('draft', snap))
  studentReports.forEach((snap) => describe('published', snap))
  if (studentDrafts.length + studentReports.length === 0) console.log('  No report card records found for this student.')
  console.log('')
}
process.exit(0)
