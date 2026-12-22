import emailjs from 'emailjs-com'
import { EMAILJS_SERVICE_ID, EMAILJS_PUBLIC_KEY } from '../../config/emailjs'

// Use the division-specific list verified by Firestore on submission.
// Keep private fields and attachments inside the authenticated review page.
export async function notifyAbsence({ id, fields, status, reviewerEmails }) {
  if (status !== 'pending' || !import.meta.env.PROD ||
      import.meta.env.VITE_FIREBASE_PROJECT_ID !== 'tarbiyah-sms' ||
      import.meta.env.VITE_ENV === 'staging' ||
      !['tlasms.com', 'www.tlasms.com', 'tlasms.web.app', 'tlasms.firebaseapp.com'].includes(window.location.hostname)) return

  const ece = fields.division === 'ECE'
  const params = {
    request_id: id,
    staff_name: fields.name,
    division: ece ? 'ECE (K to 2)' : fields.division,
    to_email: reviewerEmails.join(', '),
    absence_dates: fields.multiDay ? [fields.startDate, fields.endDate].join(' – ') : fields.startDate,
    duration: fields.duration,
    coverage: fields.supplyRequired === 'Yes' ? fields.method : 'Not required',
  }

  // A stalled mail service must not lock the form or cause a second submission.
  let timer
  try {
    await Promise.race([
      emailjs.send(EMAILJS_SERVICE_ID, 'template_ig8dvws', params, EMAILJS_PUBLIC_KEY),
      new Promise((_, reject) => { timer = setTimeout(reject, 12000) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
