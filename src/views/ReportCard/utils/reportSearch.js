// Shared by Admin Review and Past Report Cards so both filter the same way.

/** One label per grade ("Grade 4", "4", "grade 04" -> "4"; kindergarten -> JK / SK). */
export const normalizeGradeLabel = (value) => {
  const text = `${value || ''}`.trim()
  const lower = text.toLowerCase()
  if (!lower) return ''
  if (lower.includes('jk') || lower.includes('junior') || lower.includes('jr kindergarten')) return 'JK'
  if (lower.includes('sk') || lower.includes('senior') || lower.includes('sr kindergarten')) return 'SK'
  const number = lower.match(/\d+/)
  return number ? String(Number(number[0])) : text
}

/** Every word typed must appear in the student, teacher, report type, grade or student ID. */
export const matchesSearchText = (record, searchTerm) => {
  const words = `${searchTerm || ''}`.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = [
    record.studentName, record.selectedStudent?.fullName, record.formData?.student,
    record.teacherName, record.reportCardTypeName, record.grade && `grade ${record.grade}`,
    record.tarbiyahId, record.studentId,
  ].filter(Boolean).join(' ').toLowerCase()
  return words.every((word) => haystack.includes(word))
}
