import React, { useEffect, useRef, useState } from 'react'
import {
  CAlert, CBadge, CButton, CCard, CCardBody, CCardHeader, CCol, CFormCheck, CFormInput,
  CFormSelect, CFormTextarea, CRow, CSpinner,
} from '@coreui/react'
import useAuth from '../../Firebase/useAuth'

import { notifyAbsence } from './absenceEmail'
import { AbsenceError, MAX_BYTES, request, watchPendingApprovals } from './absenceStore'

const divisionOptions = { ECE: 'ECE (K to 2)', 'Gr. 3-6': 'Gr. 3-6', 'Gr. 7-8': 'Gr. 7-8' }
const reasons = ['Sick', 'Family', 'Medical', 'Personal', 'Bereavement', 'PD', 'Unpaid Leave']
const durations = ['Full Day', 'AM Only', 'PM Only', 'Custom Periods']
const methods = ['Admin to find coverage', 'Pre-Arranged by teacher/staff']
const statuses = { draft: 'Draft', pending: 'Pending review', approved: 'Approved', declined: 'Declined' }

const dateValue = (value) => value?.toDate?.().toISOString() || value || ''

const actionMessages = {
  list: 'We couldn’t load your absence requests. Try again in a moment.',
  save: 'We couldn’t confirm that your draft was saved. Your entries are still here. Try Save draft again.',
  submit: 'We couldn’t confirm that your request was sent. Your entries are still here. Try submitting again.',
  decide: 'We couldn’t confirm your decision. Refresh requests to check its status before trying again.',
  download: 'We couldn’t download this attachment. Try again in a moment.',
}

function Section({ title, children }) {
  return (
    <CCard className="mb-3">
      <CCardHeader><h2 className="h5 mb-0">{title}</h2></CCardHeader>
      <CCardBody>{children}</CCardBody>
    </CCard>
  )
}

function RadioGroup({ name, label, options, value, onChange, required = true }) {
  return (
    <fieldset className="mb-3">
      <legend className="fs-6 mb-1">{label}</legend>
      {options.map((option, index) => (
        <CFormCheck key={option} type="radio" name={name} id={`${name}-${index}`}
          label={option} checked={value === option} onChange={() => onChange(option)}
          required={required && index === 0} />
      ))}
    </fieldset>
  )
}

function RequestDetails({ item, download, busy }) {
  const f = item.fields
  const details = {
    'Teacher/staff name': f.name, 'Grade / role': f.gradeRole, Division: divisionOptions[f.division],
    'Absence reason': f.reason, 'Start date': f.startDate, 'End date': f.endDate,
    Duration: f.duration, 'Custom periods': f.customPeriods, 'Supply required': f.supplyRequired,
    Method: f.method, 'Name of supply': f.supplyName, 'Grade/class': f.gradeClass,
    'Supervision duty': f.supervision, 'Classroom entry and printed materials': f.entry,
    'Notes for the supply teacher': f.notes,
  }
  return (
    <>
      <dl className="row mb-2">
        {Object.entries(details).filter(([, value]) => value).map(([label, value]) => (
          <React.Fragment key={label}>
            <dt className="col-sm-4">{label}</dt>
            <dd className="col-sm-8 text-break" style={{ whiteSpace: 'pre-wrap' }}>{value}</dd>
          </React.Fragment>
        ))}
      </dl>
      {item.attachments.map((file, index) => (
        <CButton key={index} type="button" className="me-2 mb-2 text-break" size="sm" color="secondary"
          variant="outline" disabled={!!busy} onClick={() => download(item, index)}>{file.category === 'supporting' ? 'Supporting document' : 'Classroom attachment'}: {file.name}</CButton>
      ))}
    </>
  )
}

export default function StaffAbsence() {
  const { user, role, loading } = useAuth()
  const [reviewId] = useState(() => new URLSearchParams(window.location.hash.split('?')[1]).get('review'))
  const linkedRequest = useRef(null)
  const [records, setRecords] = useState(null)
  const [tab, setTab] = useState('mine')
  const [draft, setDraft] = useState(null)
  const [fields, setFields] = useState({})
  const [keep, setKeep] = useState([])
  const [files, setFiles] = useState([])
  const [busy, setBusy] = useState('')
  const errorRef = useRef(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirm, setConfirm] = useState(null)
  const [loadVersion, setLoadVersion] = useState(0)
  const isAdmin = role === 'admin' || role === 'schooladmin'
  const reviewer = records?.reviewer === true
  const canSeeReviewTabs = isAdmin || records?.reviewer
  const staff = isAdmin || ['faculty', 'teacher', 'staff'].includes(role)

  useEffect(() => {
    if (loading || !user || !staff) return
    let active = true
    request('list', { isAdmin }).then((result) => {
      if (!active) return
      setRecords(result)
      if (reviewId && result.reviewer && !loadVersion) {
        if (result.inbox.some(item => item.id === reviewId)) setTab('awaiting')
        else if (result.history.some(item => item.id === reviewId)) setTab('history')
        else setError('This request is unavailable. Check your account or refresh the list.')
      }
    }).catch((failure) => {
      if (active) setError(failure instanceof AbsenceError ? failure.message : actionMessages.list)
    })
    return () => { active = false }
  }, [loading, user, staff, isAdmin, loadVersion, reviewId])

  useEffect(() => {
    linkedRequest.current?.scrollIntoView?.({ block: 'nearest' })
  }, [tab])

  useEffect(() => {
    if (!reviewer || !user || loading) return
    return watchPendingApprovals(isAdmin,
      (lists) => setRecords((current) => {
        if (!current) return current
        const decisions = new Map(lists.history.filter(item => item.isOwn).map(item => [item.id, item]))
        return { ...current, ...lists, mine: current.mine.map(item => decisions.get(item.id) || item) }
      }),
      () => setError('We couldn’t update the approval queue. Refresh requests to try again.'))
  }, [isAdmin, reviewer, user, loading, loadVersion])

  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])

  const refresh = () => {
    setError('')
    setConfirm(null)
    setLoadVersion((version) => version + 1)
  }

  const openDraft = (item) => {
    setError('')
    setNotice('')
    setDraft(item || { id: crypto.randomUUID(), revision: 0, attachments: [] })
    setFields(item?.fields || { name: user.displayName || '' })
    setKeep(item?.attachments.map((_, index) => index) || [])
    setFiles([])
  }

  const run = async (action, operation) => {
    setBusy(action)
    setError('')
    setNotice('')
    try {
      await operation()
    } catch (failure) {
      setError(failure instanceof AbsenceError ? failure.message : actionMessages[action])
    } finally {
      setBusy('')
    }
  }

  const persist = (action) => run(action, async () => {
    const record = await request(action, {
      id: draft.id, revision: draft.revision, fields, keep, files, draft,
    })
    setRecords((current) => ({ ...current, mine: [record, ...current.mine.filter((item) => item.id !== record.id)] }))
    if (action === 'save') {
      openDraft(record)
      setNotice('Draft saved.')
    } else {
      setDraft(null)
      setNotice('Request submitted. Check My Requests for the decision.')
      try {
        await notifyAbsence(record)
      } catch {
        setNotice('')
        setError('Your request was submitted and is visible to reviewers in SMS. We couldn’t confirm the email notification. Please don’t resubmit.')
      }
    }
  })

  const decide = (item, status) => run('decide', async () => {
    const decision = await request('decide', { id: item.id, revision: item.revision, status })
    setConfirm(null)
    setRecords((current) => ({
      ...current,
      inbox: current.inbox.filter(({ id }) => id !== item.id),
      history: [decision, ...(current.history || []).filter(({ id }) => id !== item.id)],
    }))
    setNotice(`Request ${status}. It is now in Absence Records.`)
  })

  const download = (item, index) => run('download', async () => {
    const file = await request('download', { id: item.id, revision: item.revision, index })
    const url = URL.createObjectURL(new Blob([file.bytes], { type: file.type }))
    const link = document.createElement('a')
    link.href = url
    link.download = file.name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })

  const addFiles = (event, category) => {
    const selection = Array.from(event.target.files)
    event.target.value = ''
    const combined = [...files, ...selection.map((file) => ({ file, category }))]
    const total = combined.reduce((sum, { file }) => sum + file.size, 0) +
      keep.reduce((sum, index) => sum + draft.attachments[index].size, 0)
    if (keep.length + combined.length > 5 || total > MAX_BYTES ||
        selection.some((file) => !/\.(pdf|docx)$/i.test(file.name) || file.size === 0 || file.name.length > 150)) {
      setError('Choose up to five PDF or DOCX files totaling 4.5 MB or less.')
      return
    }
    setError('')
    setFiles(combined)
  }

  const attachmentInput = (category, label) => (
    <>
      <CFormInput type="file" id={`attachment-${category}`} label={label}
        text={category === 'supporting'
          ? 'PDF or DOCX. Shared with admins and assigned reviewers in SMS. All uploads combined: up to five files, 4.5 MB total.'
          : 'PDF or DOCX.'}
        accept=".pdf,.docx" multiple onChange={(event) => addFiles(event, category)} />
      <ul className="list-unstyled mt-2 mb-0">
        {keep.map((index) => {
          const file = draft.attachments[index]
          if ((file.category || 'classroom') !== category) return null
          return (
            <li key={index} className="text-break">{file.name}{' '}
              <CButton type="button" size="sm" color="link" onClick={() => download(draft, index)}>Download</CButton>
              <CButton type="button" size="sm" color="link" aria-label={`Remove ${file.name}`}
                onClick={() => setKeep((current) => current.filter((value) => value !== index))}>Remove</CButton>
            </li>
          )
        })}
        {files.map(({ file, category: fileCategory }, index) => fileCategory === category && (
          <li key={index} className="text-break">{file.name}{' '}
            <CButton type="button" size="sm" color="link" aria-label={`Remove ${file.name}`}
              onClick={() => setFiles((current) => current.filter((_, value) => value !== index))}>Remove</CButton>
          </li>
        ))}
      </ul>
    </>
  )

  const change = (name, value) => setFields((current) => ({ ...current, [name]: value }))
  const bind = (name) => ({
    id: name, value: fields[name] || '', onChange: (event) => change(name, event.target.value),
  })
  const select = (name, label, options) => (
    <CFormSelect {...bind(name)} label={label} required>
      <option value="">Select an option</option>
      {Object.entries(options).map(([value, option]) => <option key={value} value={value}>{option}</option>)}
    </CFormSelect>
  )

  if (loading) return <CSpinner aria-label="Loading staff access" />
  if (!user || !staff) return <CAlert color="warning">Staff sign-in is required.</CAlert>

  return (
    <>
      <h1 className="h3 mb-3">Report an Absence &amp; Request a Supply Teacher</h1>
      {error && (
        <div ref={errorRef} tabIndex={-1}>
          <CAlert color="warning" role="alert">
            <p className="mb-0">{error}</p>
            {!records && <CButton size="sm" color="warning" variant="outline" className="mt-2" onClick={refresh}>Try again</CButton>}
            {records && !draft && <CButton size="sm" color="warning" variant="outline" className="mt-2" onClick={refresh}>Refresh requests</CButton>}
          </CAlert>
        </div>
      )}
      {notice && <CAlert color="success" role="status">{notice}</CAlert>}
      {!records && !error && <div role="status"><CSpinner size="sm" className="me-2" />Loading absence requests…</div>}
      {records && canSeeReviewTabs && !draft && (
        <div className="nav nav-pills gap-2 mb-3" role="group" aria-label="Absence views">
          {Object.entries({ mine: 'My Requests', awaiting: 'Awaiting Approval', history: 'Absence Records' }).map(([key, label]) => (
            <button key={key} type="button" className={`nav-link ${tab === key ? 'active' : ''}`}
              aria-pressed={tab === key} disabled={!!busy}
              onClick={() => { setConfirm(null); setTab(key) }}>
              {label}
              {key === 'awaiting' && isAdmin && records.inbox.length > 0 && (
                <CBadge color={tab === key ? 'light' : 'primary'} textColor={tab === key ? 'dark' : undefined}
                  shape="rounded-pill" className="ms-2" aria-label={`${records.inbox.length} pending`}>
                  {records.inbox.length}
                </CBadge>
              )}
            </button>
          ))}
        </div>
      )}
      {records && canSeeReviewTabs && !draft && tab === 'awaiting' && (
        <Section title="Awaiting Approval">
          {!records.reviewer && <p className="mb-0">Your admin access couldn’t be verified. Ask the school office to check your role.</p>}
          {records.reviewer && !records.inbox.length && <p className="mb-0">No requests awaiting approval.</p>}
          {records.inbox.map((item) => (
            <details key={item.id} className="border-top py-3" open={item.id === reviewId}
              ref={item.id === reviewId ? linkedRequest : null}>
              <summary>
                <span className="fw-semibold">{item.fields.name}</span> · {item.fields.startDate} · {divisionOptions[item.fields.division]}
                {item.isOwn ? (
                  <CBadge color="secondary" className="ms-3">Your request</CBadge>
                ) : (
                  <span className="ms-3 text-primary text-decoration-underline">Review request</span>
                )}
              </summary>
              <div className="mt-3">
                <RequestDetails item={item} download={download} busy={busy} />
                {item.isOwn && <p>Another reviewer must approve or decline your request.</p>}
                {!item.isOwn && confirm?.id === item.id ? (
                  <div>
                    <p>Confirm you want to {confirm.status === 'approved' ? 'approve' : 'decline'} this request.</p>
                    <CButton color="primary" disabled={!!busy} onClick={() => decide(item, confirm.status)}>{busy === 'decide' ? 'Saving decision…' : 'Confirm decision'}</CButton>
                    <CButton color="secondary" variant="outline" className="ms-2" disabled={!!busy}
                      onClick={() => setConfirm(null)}>Cancel</CButton>
                  </div>
                ) : (
                  <div>
                    <CButton color="primary" disabled={item.isOwn || !!busy}
                      onClick={() => setConfirm({ id: item.id, status: 'approved' })}>Approve</CButton>
                    <CButton color="danger" variant="outline" className="ms-2" disabled={item.isOwn || !!busy}
                      onClick={() => setConfirm({ id: item.id, status: 'declined' })}>Decline</CButton>
                  </div>
                )}
              </div>
            </details>
          ))}
        </Section>
      )}
      {records && canSeeReviewTabs && !draft && tab === 'history' && (
        <Section title="Absence Records">
          {!records.reviewer && <p className="mb-0">Your admin access couldn’t be verified. Ask the school office to check your role.</p>}
          {records.reviewer && !(records.history || []).length && <p className="mb-0">No approved or declined requests yet.</p>}
          {[...(records.history || [])].sort((a, b) => dateValue(b.decidedAt).localeCompare(dateValue(a.decidedAt))).map((item) => (
            <details key={item.id} className="border-top py-3" open={item.id === reviewId}
              ref={item.id === reviewId ? linkedRequest : null}>
              <summary>{item.fields.name} · {item.fields.startDate} · {statuses[item.status]}</summary>
              <div className="mt-3">
                <p className="text-body-secondary">Decision by {item.decidedBy} on {dateValue(item.decidedAt).slice(0, 10)}</p>
                <RequestDetails item={item} download={download} busy={busy} />
              </div>
            </details>
          ))}
        </Section>
      )}
      {records && !draft && (!canSeeReviewTabs || tab === 'mine') && (
        <Section title="My absence requests">
          <CButton color="primary" className="mb-3" disabled={!!busy} onClick={() => openDraft()}>New absence request</CButton>
          {!records.mine.length && <p className="mb-0">You have no saved requests.</p>}
          {[...records.mine].sort((a, b) => dateValue(b.updatedAt).localeCompare(dateValue(a.updatedAt))).map((item) => (
            <details key={item.id} className="border-top py-3">
              <summary>{item.fields.startDate || 'Dates to be added'} · {statuses[item.status]}</summary>
              <div className="mt-3">
                <RequestDetails item={item} download={download} busy={busy} />
                {item.status === 'pending' && isAdmin && <p>Another admin must review your request. You can’t approve or decline it yourself.</p>}
                {item.status === 'draft' && <CButton color="secondary" disabled={!!busy} onClick={() => openDraft(item)}>Edit draft</CButton>}
              </div>
            </details>
          ))}
        </Section>
      )}
      {draft && (
        <form onSubmit={(event) => { event.preventDefault(); persist('submit') }}>
          <fieldset disabled={!!busy}>
            <Section title="1. Absence details">
              <CRow className="g-3 mb-3">
                <CCol md={6}><CFormInput {...bind('name')} label="Teacher/staff name" maxLength={160} required /></CCol>
                <CCol md={6}><CFormInput {...bind('gradeRole')} label="Grade / role" maxLength={160} required /></CCol>
                <CCol md={6}>{select('division', 'Division', divisionOptions)}</CCol>
                <CCol md={6}>{select('reason', 'Absence reason', Object.fromEntries(reasons.map((reason) => [reason, reason])))}</CCol>
                <CCol md={6}><CFormInput {...bind('startDate')} type="date" label="Start date" required /></CCol>
                <CCol md={6}><CFormInput {...bind('endDate')} type="date" label="End date"
                  value={fields.multiDay ? fields.endDate || '' : fields.startDate || ''}
                  min={fields.startDate} disabled={!fields.multiDay} required={fields.multiDay} /></CCol>
                <CCol xs={12}><CFormCheck id="multiDay" label="Multi-day" checked={!!fields.multiDay}
                  onChange={(event) => change('multiDay', event.target.checked)} /></CCol>
              </CRow>
              <RadioGroup name="duration" label="Duration" options={durations} value={fields.duration}
                onChange={(value) => change('duration', value)} />
              {fields.duration === 'Custom Periods' &&
                <CFormInput {...bind('customPeriods')} label="Specify the periods" maxLength={500} required />}
              <div className="mt-3">
                {attachmentInput('supporting', 'Doctor’s note or other supporting documents (optional)')}
              </div>
            </Section>
            <Section title="2. Supply teacher request">
              <RadioGroup name="supplyRequired" label="Supply required?" options={['Yes', 'No']} value={fields.supplyRequired}
                onChange={(value) => change('supplyRequired', value)} />
              {fields.supplyRequired === 'Yes' && (
                <>
                  <RadioGroup name="method" label="Method" options={methods} value={fields.method}
                    onChange={(value) => change('method', value)} />
                  {fields.method === methods[1] &&
                    <CFormInput {...bind('supplyName')} label="Name of supply teacher" maxLength={160} required />}
                </>
              )}
            </Section>
            <Section title="3. Classroom & lesson instructions">
              <CRow className="g-3">
                <CCol md={6}><CFormInput {...bind('gradeClass')} label="Grade/class" maxLength={160} /></CCol>
                <CCol md={6}><CFormInput {...bind('supervision')} label="Supervision duty" maxLength={1000} /></CCol>
                <CCol xs={12}><CFormTextarea {...bind('entry')} rows={3} label="Classroom entry and printed materials" maxLength={4000} /></CCol>
                <CCol xs={12}><CFormTextarea {...bind('notes')} rows={3} label="Additional notes for the supply teacher" maxLength={4000} /></CCol>
                <CCol xs={12}>
                  {attachmentInput('classroom', 'Upload lesson plans, seating charts or other attachments')}
                </CCol>
              </CRow>
            </Section>
            <p>You can check the decision under My Requests.</p>
            <div className="d-flex flex-wrap gap-2 mb-4">
              <CButton type="submit" color="primary">{busy === 'submit' ? 'Submitting…' : 'Submit request'}</CButton>
              <CButton type="button" color="secondary" variant="outline" onClick={() => persist('save')}>{busy === 'save' ? 'Saving draft…' : 'Save draft'}</CButton>
              <CButton type="button" color="link" onClick={() => { setDraft(null); setError(''); setNotice('') }}>Back to requests</CButton>
            </div>
          </fieldset>
        </form>
      )}
    </>
  )
}
