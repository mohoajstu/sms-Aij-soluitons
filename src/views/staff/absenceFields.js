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

export function validateFields(input, submitting) {
  const fields = {}
  for (const [key, max] of Object.entries(textFields)) {
    const value = input?.[key] ?? ''
    if (typeof value !== 'string' || value.length > max) throw new Error('A form field is too long or invalid.')
    fields[key] = value.trim()
  }
  for (const [key, values] of Object.entries(choices)) {
    const value = input?.[key] ?? ''
    if (value !== '' && !values.includes(value)) throw new Error('Select a valid form option.')
    fields[key] = value
  }
  fields.multiDay = input?.multiDay === true
  if (!fields.multiDay) fields.endDate = fields.startDate
  if (fields.duration !== 'Custom Periods') fields.customPeriods = ''
  if (fields.supplyRequired !== 'Yes') fields.method = ''
  if (fields.method !== 'Pre-Arranged by teacher/staff') fields.supplyName = ''

  if (submitting) {
    if (['name', 'gradeRole', 'division', 'reason', 'duration', 'supplyRequired'].some((key) => !fields[key])) {
      throw new Error('Complete the required absence and supply fields.')
    }
    if (!validDate(fields.startDate) || !validDate(fields.endDate) ||
        (fields.multiDay && fields.endDate <= fields.startDate)) {
      throw new Error('Enter a valid date range. A multi-day absence ends after its start date.')
    }
    if ((fields.duration === 'Custom Periods' && !fields.customPeriods) ||
        (fields.supplyRequired === 'Yes' && !fields.method) ||
        (fields.method === 'Pre-Arranged by teacher/staff' && !fields.supplyName)) {
      throw new Error('Complete the selected duration and coverage details.')
    }
  }
  return fields
}
