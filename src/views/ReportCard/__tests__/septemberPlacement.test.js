import { describe, it, expect } from 'vitest'
import { applySeptemberPlacement, getNextGrade } from '../utils/septemberPlacement'
import { matchesSearchText, normalizeGradeLabel } from '../utils/reportSearch'
import { getStudentOen, mergeFormDataWithStudent } from '../utils/mergeFormDataWithStudent'
import { matchesReportScope } from '../utils/reportScope'

describe('Grade in September', () => {
  it('derives the next grade', () => {
    expect(getNextGrade('4')).toBe('5')
    expect(getNextGrade('Grade 7')).toBe('8')
    expect(getNextGrade('SK')).toBe('1')
    expect(getNextGrade('JK')).toBe('SK')
    expect(getNextGrade('')).toBe('')
  })

  it('fills nextGrade on Term 2 provincial report cards only when blank', () => {
    expect(applySeptemberPlacement({ grade: '4' }, '1-6-report-card', 'term2').nextGrade).toBe('5')
    expect(applySeptemberPlacement({ grade: '7' }, '7-8-report-card', 'term2').nextGrade).toBe('8')
    expect(applySeptemberPlacement({ grade: '4', nextGrade: '4' }, '1-6-report-card', 'term2').nextGrade).toBe('4')
    expect(applySeptemberPlacement({ grade: '4' }, '1-6-report-card', 'term1').nextGrade).toBeUndefined()
    expect(applySeptemberPlacement({ grade: '4' }, '1-6-progress', 'term2').nextGrade).toBeUndefined()
  })

  it('ticks the Kindergarten placement box on Term 2 when neither is ticked', () => {
    const sk = applySeptemberPlacement({ grade: 'SK' }, 'kg-report', 'term2')
    expect(sk).toMatchObject({ placementInSeptemberGrade1: true, placementInSeptemberKG2: false })
    const jk = applySeptemberPlacement({ grade: 'JK' }, 'kg-report', 'term2')
    expect(jk).toMatchObject({ placementInSeptemberGrade1: false, placementInSeptemberKG2: true })
    const chosen = { grade: 'SK', placementInSeptemberKG2: true }
    expect(applySeptemberPlacement(chosen, 'kg-report', 'term2')).toBe(chosen)
    expect(applySeptemberPlacement({ grade: 'SK' }, 'kg-report', 'term1').placementInSeptemberGrade1).toBeUndefined()
  })
})

describe('report search and grade filter', () => {
  it('normalizes grade labels', () => {
    expect(normalizeGradeLabel('Grade 4')).toBe('4')
    expect(normalizeGradeLabel('04')).toBe('4')
    expect(normalizeGradeLabel('sk')).toBe('SK')
    expect(normalizeGradeLabel('Junior Kindergarten')).toBe('JK')
    expect(normalizeGradeLabel(undefined)).toBe('')
  })

  it('matches every typed word in any order, and tolerates missing fields', () => {
    const record = { studentName: 'Muhammad Ahmed Siddiqui', grade: 'SK' }
    expect(matchesSearchText(record, 'siddiqui muhammad')).toBe(true)
    expect(matchesSearchText(record, 'grade sk')).toBe(true)
    expect(matchesSearchText(record, 'musa')).toBe(false)
    expect(matchesSearchText({}, 'anything')).toBe(false)
    expect(matchesSearchText({}, '  ')).toBe(true)
  })

  it('lets "all" school years match any year', () => {
    const current = { label: '2026-2027', startDate: '2026-09-02' }
    const lastYear = { schoolYear: '2025-2026', term: 'term1' }
    expect(matchesReportScope(lastYear, 'all', 'term1', current)).toBe(true)
    expect(matchesReportScope(lastYear, '2026-2027', 'term1', current)).toBe(false)
  })
})

describe('student OEN and earlier-year reports', () => {
  it('reads the OEN from every place People stores it', () => {
    expect(getStudentOen({ schooling: { oen: '111' } })).toBe('111')
    expect(getStudentOen({ personalInfo: { oen: '222' } })).toBe('222')
    expect(getStudentOen({ schooling: { notes: 'Allergies/Medical Conditions: none\nOEN: 333-444-555' } })).toBe('333-444-555')
    expect(getStudentOen({})).toBe('')
  })

  it('keeps an earlier-year report\'s grade, attendance and OEN', () => {
    const saved = { grade: '4', daysAbsent: 2, totalDaysAbsent: 5, OEN: '999', student: 'Old Name' }
    const student = { id: 'S1', fullName: 'New Name', grade: '5', oen: '', currentTermAbsenceCount: 0, yearAbsenceCount: 0 }
    const merged = mergeFormDataWithStudent(saved, student, { keepReportedValues: true })
    expect(merged).toMatchObject({ grade: '4', daysAbsent: 2, totalDaysAbsent: 5, OEN: '999', oen: '999', student: 'New Name' })
  })

  it('does not carry another student\'s OEN over in the editor', () => {
    const merged = mergeFormDataWithStudent({ OEN: 'previous-child' }, { id: 'S2', fullName: 'B', grade: '3' })
    expect(merged.OEN).toBe('')
  })
})
