// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://tlasms.com/"}
import emailjs from 'emailjs-com'
import React, { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import StaffAbsence from '../StaffAbsence'
import useAuth from '../../../Firebase/useAuth'

import { request } from '../absenceStore'

vi.mock('emailjs-com', () => ({ default: { send: vi.fn() } }))
vi.mock('../absenceStore', () => ({
  AbsenceError: class extends Error {},
  MAX_BYTES: 4.5 * 1024 * 1024,
  request: vi.fn(),
  watchPendingApprovals: () => () => {},
}))
vi.mock('../../../Firebase/useAuth', () => ({ default: vi.fn() }))

let root
let container
const successfulList = () => ({ mine: [], inbox: [], reviewer: false })
const render = () => act(async () => root.render(<StaffAbsence />))
const click = (label) => act(async () =>
  [...container.querySelectorAll('button')].find((button) => (button.textContent === label || button.firstChild?.textContent === label)).click())

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  useAuth.mockReturnValue({ user: { displayName: 'Test Teacher' }, role: 'faculty', loading: false })
  request.mockReset()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  emailjs.send.mockReset()
  vi.unstubAllEnvs()
  window.location.hash = ''
})

it('shows a helpful message during a network outage and loads requests after retry', async () => {
  request.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(successfulList())
  await render()
  expect(container.querySelector('[role="alert"]').textContent).toContain('We couldn’t load your absence requests')
  expect(container.textContent).not.toContain('Failed to fetch')
  await click('Try again')
  expect(container.textContent).toContain('New absence request')
  expect(container.querySelector('[role="alert"]')).toBeNull()
})

it('keeps the draft open when a save cannot be confirmed', async () => {
  request.mockResolvedValueOnce(successfulList()).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await render()
  await click('New absence request')
  await click('Save draft')
  expect(container.querySelector('[role="alert"]').textContent).toContain('Your entries are still here')
  expect(container.querySelector('#name').value).toBe('Test Teacher')
  expect(container.textContent).toContain('Save draft')
  expect(container.textContent).not.toContain('Failed to fetch')
})

it('explains why an admin cannot decide their own pending request', async () => {
  useAuth.mockReturnValue({ user: { displayName: 'Test Admin' }, role: 'admin', loading: false })
  const own = { id: 'own', status: 'pending', fields: { name: 'Test Admin' }, attachments: [] }
  request.mockResolvedValue({ reviewer: true, mine: [own], inbox: [{ ...own, isOwn: true }], history: [] })
  await render()
  await click('Awaiting Approval')
  expect(container.querySelector('[aria-label="1 pending"]').textContent).toBe('1')
  const summary = container.querySelector('summary')
  expect(summary.textContent).toContain('Your request')
  await act(async () => summary.click())
  expect(container.textContent).toContain('Another reviewer must approve or decline')
  for (const label of ['Approve', 'Decline']) {
    const button = [...container.querySelectorAll('button')].find(b => b.textContent === label)
    expect(button.disabled).toBe(true)
    await act(async () => button.click())
    expect(container.textContent).not.toContain('Confirm decision')
  }
})

it('keeps Awaiting Approval out of the regular staff view', async () => {
  request.mockResolvedValue(successfulList())
  await render()
  expect(container.textContent).toContain('My absence requests')
  expect(container.textContent).not.toContain('Awaiting Approval')
})

it.each(['Approve', 'Decline'])('lets an admin review and %s a request', async (action) => {
  const status = action.toLowerCase() + 'd'
  useAuth.mockReturnValue({ user: { displayName: 'Test Reviewer' }, role: 'admin', loading: false })
  const pending = {
    id: 'test-request', revision: 1, status: 'pending',
    fields: { name: 'Test Teacher', startDate: '2026-12-18', division: 'ECE' },
    attachments: [],
  }
  request.mockResolvedValueOnce({
    mine: [], inbox: [pending], history: [], reviewer: true,
  }).mockResolvedValueOnce({
    ...pending, status, decidedBy: 'reviewer@example.com', decidedAt: '2026-12-18T18:00:00Z',
  })
  await render()
  const pendingBadge = () => container.querySelector('[aria-label="1 pending"]')
  expect(pendingBadge()?.textContent).toBe('1')
  await click('Awaiting Approval')
  const summary = container.querySelector('summary')
  expect(summary.textContent).toContain('Review request')
  await act(async () => summary.click())
  expect(container.querySelector('details').open).toBe(true)
  await click(action)
  await click('Confirm decision')
  expect(pendingBadge()).toBeNull()
  expect(container.textContent).toContain('No requests awaiting approval')
  await click('Absence Records')
  expect(container.querySelector('summary').textContent).toContain('Test Teacher · 2026-12-18 · ' + action + 'd')
})

it('hides the pending count for a designated reviewer whose SMS role is faculty', async () => {
  request.mockResolvedValue({ ...successfulList(), reviewer: true, inbox: [{
    id: 'pending', status: 'pending', fields: { name: 'Test Teacher' }, attachments: [],
  }] })
  await render()
  expect(container.textContent).toContain('Awaiting Approval')
  expect(container.querySelector('[aria-label="1 pending"]')).toBeNull()
})

const reviewers = ['ghazala.choudhary', 'kiran.elahi', 'nadia.mirza', 'wala.omorri']
  .map(name => name + '@tarbiyahlearning.ca')
const submitted = {
  id: 'example', status: 'pending', attachments: [{ name: 'private.pdf' }],
  fields: {
    name: 'Example', startDate: '2027-01-15', division: 'ECE', duration: 'Full Day',
    supplyRequired: 'No', reason: 'Medical', notes: 'Private',
  },
  reviewerEmails: reviewers,
}
async function startForm() {
  vi.stubEnv('PROD', true)
  vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'tarbiyah-sms')
  vi.stubEnv('VITE_ENV', 'production')
  request.mockResolvedValueOnce(successfulList())
  await render()
  await click('New absence request')
}
const submit = () => act(async () => {
  container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
})

it.each(['ECE', 'Gr. 3-6', 'Gr. 7-8'])('emails only the committed %s reviewers and allowed details', async division => {
  await startForm()
  const addresses = division === 'ECE' ? reviewers : reviewers.slice(0, 3)
  request.mockResolvedValueOnce({
    ...submitted, fields: { ...submitted.fields, division }, reviewerEmails: addresses,
  })
  await submit()
  expect(emailjs.send).toHaveBeenCalledTimes(1)
  expect(emailjs.send).toHaveBeenCalledWith('service_t6357f8', 'template_ig8dvws', {
    request_id: 'example', staff_name: 'Example', absence_dates: '2027-01-15',
    duration: 'Full Day', coverage: 'Not required', to_email: addresses.join(', '),
    division: division === 'ECE' ? 'ECE (K to 2)' : division,
  }, expect.any(String))
})

it('skips email for drafts, failed writes and staging submissions', async () => {
  await startForm()
  request.mockResolvedValueOnce({ ...submitted, status: 'draft' })
    .mockRejectedValueOnce(new Error()).mockResolvedValueOnce(submitted)
  await click('Save draft')
  await submit()
  vi.stubEnv('VITE_ENV', 'staging')
  await submit()
  expect(emailjs.send).not.toHaveBeenCalled()
})

it('keeps the submitted request visible if the sender fails', async () => {
  await startForm()
  request.mockResolvedValueOnce(submitted)
  emailjs.send.mockRejectedValueOnce(new Error('Failed to fetch'))
  await submit()
  expect(container.textContent).toContain('Please don’t resubmit')
  expect(container.textContent).toContain('Pending review')
  expect(container.textContent).not.toContain('Failed to fetch')
  expect(container.querySelector('form')).toBeNull()
})

it.each(['inbox', 'history'])('opens the linked request from the authorized %s list', async list => {
  window.location.hash = '#/timekeeping/absence?review=example'
  useAuth.mockReturnValue({ user: {}, role: 'admin', loading: false })
  request.mockResolvedValueOnce({ mine: [], reviewer: true, inbox: [], history: [], [list]: [submitted] })
  await render()
  expect(container.querySelector('details')?.open).toBe(true)
})
