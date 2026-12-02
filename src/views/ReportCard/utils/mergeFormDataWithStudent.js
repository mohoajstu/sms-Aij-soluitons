/**
 * A student's OEN wherever People management has stored it: the schooling
 * field, older top-level/personal fields, or an "OEN: ..." line in the
 * schooling notes of records imported before the field existed.
 */
export const getStudentOen = (student) => {
  if (!student) return ''
  const direct = student.schooling?.oen || student.personalInfo?.oen || student.oen || student.OEN
  if (direct && `${direct}`.trim()) return `${direct}`.trim()
  const notes = student.schooling?.notes
  if (typeof notes !== 'string') return ''
  const line = notes.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => /^OEN:\s*/i.test(entry))
  return line ? line.replace(/^OEN:\s*/i, '').trim() : ''
}

/**
 * Ensure formData student fields stay in sync with the selected student.
 * This prevents stale data from a previously selected student.
 *
 * `keepReportedValues` is for reports from an earlier school year: the
 * student's record now holds this year's grade and attendance, so the
 * report keeps the grade and attendance it was written with.
 */
export const mergeFormDataWithStudent = (formData, student, { keepReportedValues = false } = {}) => {
  if (!student) return { ...(formData || {}) }

  const fullName = student.fullName || `${student.firstName || ''} ${student.lastName || ''}`.trim()
  // A saved report of this same student keeps its OEN when the record has none.
  const oen = getStudentOen(student) || (keepReportedValues ? formData?.OEN || formData?.oen || '' : '')
  const gradeValue = student.grade || student.program || ''
  const normalizedGrade = (() => {
    if (!gradeValue) return ''
    const gradeLower = gradeValue.toString().toLowerCase()
    if (gradeLower.includes('jk') || gradeLower === 'junior kindergarten' || gradeLower.includes('jr kindergarten')) return 'JK'
    if (gradeLower.includes('sk') || gradeLower === 'senior kindergarten' || gradeLower.includes('sr kindergarten')) return 'SK'
    const match = gradeValue.toString().match(/\d+/)
    return match ? match[0] : gradeValue
  })()

  if (keepReportedValues) {
    return {
      ...(formData || {}),
      student: fullName || formData?.student || '',
      student_name: fullName || formData?.student_name || '',
      name: fullName || formData?.name || '',
      studentId: student.id || student.studentId || formData?.studentId || '',
      OEN: oen,
      oen: oen,
      grade: formData?.grade || normalizedGrade || '',
    }
  }

  return {
    ...(formData || {}),
    student: fullName,
    student_name: fullName,
    name: fullName, // Quran report uses "name"
    studentId: student.id || student.studentId || '',
    OEN: oen,
    oen: oen,
    // Only overwrite grade if the student record has a value;
    // otherwise keep whatever the formData already has.
    grade: normalizedGrade || formData?.grade || '',
    daysAbsent: student.currentTermAbsenceCount ?? formData?.daysAbsent ?? 0,
    totalDaysAbsent: student.yearAbsenceCount ?? formData?.totalDaysAbsent ?? 0,
    timesLate: student.currentTermLateCount ?? formData?.timesLate ?? 0,
    totalTimesLate: student.yearLateCount ?? formData?.totalTimesLate ?? 0,
  }
}
