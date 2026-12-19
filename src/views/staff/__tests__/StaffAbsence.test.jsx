// @vitest-environment jsdom
import React, { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import StaffAbsence from '../StaffAbsence'
import useAuth from '../../../Firebase/useAuth'

vi.mock('../../../firebase', () => ({
  auth: { currentUser: { getIdToken: async () => 'test-token' } },
}))
vi.mock('../../../Firebase/useAuth', () => ({ default: vi.fn() }))

let root
let container
let fetchMock
const successfulList = () => ({ ok: true, json: async () => ({ mine: [], inbox: [], reviewer: false }) })
const render = () => act(async () => root.render(<StaffAbsence />))
const click = (label) => act(async () =>
  [...container.querySelectorAll('button')].find((button) => button.textContent === label).click())

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  useAuth.mockReturnValue({ user: { displayName: 'Test Teacher' }, role: 'faculty', loading: false })
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('shows a helpful message during a network outage and loads requests after retry', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(successfulList())
  await render()
  expect(container.querySelector('[role="alert"]').textContent).toContain('We couldn’t load your absence requests')
  expect(container.textContent).not.toContain('Failed to fetch')
  await click('Try again')
  expect(container.textContent).toContain('New absence request')
  expect(container.querySelector('[role="alert"]')).toBeNull()
})

it('keeps the draft open when a save cannot be confirmed', async () => {
  fetchMock.mockResolvedValueOnce(successfulList()).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await render()
  await click('New absence request')
  await click('Save draft')
  expect(container.querySelector('[role="alert"]').textContent).toContain('Your entries are still here')
  expect(container.querySelector('#name').value).toBe('Test Teacher')
  expect(container.textContent).toContain('Save draft')
  expect(container.textContent).not.toContain('Failed to fetch')
})

it('shows Awaiting Approval to admins and explains when review access is needed', async () => {
  useAuth.mockReturnValue({ user: { displayName: 'Test Admin' }, role: 'admin', loading: false })
  fetchMock.mockResolvedValue(successfulList())
  await render()
  expect(container.textContent).toContain('Awaiting Approval')
  expect(container.textContent).toContain('My absence requests')
  await click('Awaiting Approval')
  expect(container.textContent).toContain('designated absence reviewers')
  await click('Absence Records')
  expect(container.textContent).toContain('Absence records are available to designated reviewers')
})

it('keeps Awaiting Approval out of the regular staff view', async () => {
  fetchMock.mockResolvedValue(successfulList())
  await render()
  expect(container.textContent).toContain('My absence requests')
  expect(container.textContent).not.toContain('Awaiting Approval')
})

it('moves a decided request from Awaiting Approval into Absence Records', async () => {
  useAuth.mockReturnValue({ user: { displayName: 'Test Reviewer' }, role: 'admin', loading: false })
  const request = {
    id: 'test-request', revision: 1, status: 'pending',
    fields: { name: 'Test Teacher', startDate: '2026-12-18', division: 'ECE' },
    attachments: [],
  }
  fetchMock.mockResolvedValueOnce({
    ok: true, json: async () => ({ mine: [], inbox: [request], history: [], reviewer: true }),
  }).mockResolvedValueOnce({
    ok: true, json: async () => ({ ...request, status: 'approved', decidedBy: 'reviewer@example.com', decidedAt: '2026-12-18T18:00:00Z' }),
  })
  await render()
  await click('Awaiting Approval')
  await click('Approve')
  await click('Confirm decision')
  expect(container.textContent).toContain('No requests awaiting approval')
  await click('Absence Records')
  expect(container.querySelector('summary').textContent).toContain('Test Teacher · 2026-12-18 · Approved')
})
