/**
 * "Grade in September" on Term 2 report cards.
 *
 * Provincial (1-6, 7-8) report cards print it in the `nextGrade` field;
 * the Kindergarten report ticks one of two placement boxes. Both are
 * derived from the grade the report was written for, so admin approval,
 * re-approval and the course ZIP print it even when the teacher's saved
 * draft never stored it.
 */
import { getKindergartenDefaultsForGrade } from './reportDefaults'

const PROVINCIAL_TYPES = new Set(['1-6-report-card', '7-8-report-card'])

const isBlank = (value) => value === undefined || value === null || `${value}`.trim() === ''

export const getNextGrade = (grade) => {
  const value = `${grade || ''}`.trim().toLowerCase()
  if (!value) return ''
  if (value.includes('jk') || value.includes('junior') || value.includes('jr kindergarten')) return 'SK'
  if (value.includes('sk') || value.includes('senior') || value.includes('sr kindergarten')) return '1'
  const number = value.match(/\d+/)
  return number ? String(Number(number[0]) + 1) : ''
}

export const applySeptemberPlacement = (formData, reportTypeId, term) => {
  const data = formData || {}
  if (term !== 'term2') return data

  if (PROVINCIAL_TYPES.has(reportTypeId)) {
    if (!isBlank(data.nextGrade)) return data
    const nextGrade = getNextGrade(data.grade)
    return nextGrade ? { ...data, nextGrade } : data
  }

  if (reportTypeId === 'kg-report') {
    if (data.placementInSeptemberKG2 === true || data.placementInSeptemberGrade1 === true) return data
    const defaults = getKindergartenDefaultsForGrade(data.grade)
    if (!('placementInSeptemberKG2' in defaults)) return data
    return {
      ...data,
      placementInSeptemberKG2: defaults.placementInSeptemberKG2,
      placementInSeptemberGrade1: defaults.placementInSeptemberGrade1,
    }
  }

  return data
}
