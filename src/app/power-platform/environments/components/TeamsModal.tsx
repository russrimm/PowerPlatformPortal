'use client'

import { TrashIcon } from '@heroicons/react/24/outline'
import { useId, useRef, useState, type FormEvent } from 'react'
import { useConfirm } from '@/components/ui/use-confirm'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { ClientDataTable } from '@/components/ui/client-data-table'
import type { DataTableColumn } from '@/components/ui/data-table'
import { useToast } from '@/app/components/Toast'
import DateTime from '@/app/components/DateTime'
import type {
  ApiCollectionResponse,
  AzureGroup,
  BusinessUnit,
  DataverseTeam,
  DataverseTeamWithCount,
  SystemUser,
  TeamCounts,
} from '../types'
import { getErrorMessage, getStringFieldFromRecord, isObjectRecord } from '../types'

interface TeamsModalProps {
  isOpen: boolean
  onClose: () => void
  teams?: DataverseTeam[]
  title?: string
  instanceUrl: string | null
  envKey: string | null
  teamCounts?: TeamCounts
  onOpenMembersModal?: (envKey: string, team: DataverseTeam, instanceUrl: string) => void | Promise<void>
  onOpenRolesModal?: (team: DataverseTeam, instanceUrl: string) => void
  onTeamsUpdated?: (teams: DataverseTeam[]) => void
  onTeamDeleted?: (teamId: string) => void
}

interface TeamEditForm {
  name: string
  description: string
  administratorid: string
  businessunitid: string
}

type TeamMutationBody = {
  name: string
  description?: string
  teamtype?: number
  administratorid?: string
  businessunitid?: string
  azureactivedirectoryobjectid?: string
}

async function readJsonRecord(response: Response): Promise<Record<string, unknown>> {
  const data: unknown = await response.json().catch(() => ({}))
  return isObjectRecord(data) ? data : {}
}

async function readCollection<T>(response: Response): Promise<ApiCollectionResponse<T>> {
  const data: unknown = await response.json().catch(() => ({}))
  return isObjectRecord(data) ? data as ApiCollectionResponse<T> : {}
}

function getDataverseErrorMessage(payload: Record<string, unknown>): string | undefined {
  const details = payload.details
  if (isObjectRecord(details)) {
    const error = details.error
    if (isObjectRecord(error)) {
      const message = getStringFieldFromRecord(error, 'message')
      if (message) return message
    }
  }
  return getStringFieldFromRecord(payload, 'error') ?? getStringFieldFromRecord(payload, 'message')
}

/**
 * TeamsModal - Modal for displaying and managing Dataverse teams
 * @param {Object} props
 * @param {boolean} props.isOpen - Whether the modal is open
 * @param {Function} props.onClose - Callback to close the modal
 * @param {Array} props.teams - Array of team objects
 * @param {string} props.title - Modal title
 * @param {string} props.instanceUrl - Dataverse instance URL
 * @param {string} props.envKey - Environment key for transient state
 * @param {Object} props.teamCounts - Object mapping teamId to member count
 * @param {Function} props.onOpenMembersModal - Callback to open members modal
 * @param {Function} props.onTeamsUpdated - Callback when teams list is updated
 * @param {Function} props.onTeamDeleted - Callback when a team is deleted
 */
export default function TeamsModal({
  isOpen,
  onClose,
  teams = [],
  title = '',
  instanceUrl,
  envKey,
  teamCounts = {},
  onOpenMembersModal,
  onOpenRolesModal,
  onTeamsUpdated,
  onTeamDeleted
}: TeamsModalProps) {
  const fieldId = useId()
  const [localTeams, setLocalTeams] = useState<DataverseTeam[]>(teams)
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const confirm = useConfirm()
  const { showToast } = useToast()

  const [editOpen, setEditOpen] = useState(false)
  const [editingTeam, setEditingTeam] = useState<DataverseTeam | null>(null)
  const [editLoading, setEditLoading] = useState(false)
  const [editSaving, setEditSaving] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [editForm, setEditForm] = useState<TeamEditForm>({ name: '', description: '', administratorid: '', businessunitid: '' })
  
  // Search/filter states
  const [buOptions, setBuOptions] = useState<BusinessUnit[]>([])
  const [buLoading, setBuLoading] = useState(false)
  const [adminOptions, setAdminOptions] = useState<SystemUser[]>([])
  const [adminLoading, setAdminLoading] = useState(false)
  const [adminError, setAdminError] = useState<string | null>(null)
  const [azureGroupOptions, setAzureGroupOptions] = useState<AzureGroup[]>([])
  const [groupLoading, setGroupLoading] = useState(false)
  const [groupError, setGroupError] = useState<string | null>(null)
  const [teamtypeSel, setTeamtypeSel] = useState(0)
  
  // Search timers
  const buSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const adminSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const groupSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Update local teams when props change
  if (teams !== localTeams && teams.length !== localTeams.length) {
    setLocalTeams(teams)
  }

  if (!isOpen) return null
  const modalInstanceUrl = instanceUrl as string

  const handleClose = () => {
    setCreateOpen(false)
    setCreating(false)
    setCreateError(null)
    setEditOpen(false)
    setEditingTeam(null)
    setEditLoading(false)
    setEditSaving(false)
    setEditError(null)
    onClose()
  }

  const openEdit = async (team: DataverseTeam) => {
    if (!team?.teamid) return
    setEditOpen(true)
    setEditError(null)
    setEditingTeam(team)
    setEditLoading(true)

    try {
      if (!instanceUrl) throw new Error('Dataverse instance URL is required.')
      const p = new URLSearchParams({ instanceUrl: modalInstanceUrl })
      const res = await fetch(`/api/power-platform/dataverse/teams/${team.teamid}?${p.toString()}`)
      const j = await readJsonRecord(res)
      if (!res.ok) throw new Error(getStringFieldFromRecord(j, 'error') || 'Failed to load team')

      setEditForm({
        name: String(j.name || team?.name || '').trim(),
        description: String(j.description || '').trim(),
        administratorid: '',
        businessunitid: ''
      })
    } catch (err) {
      setEditError(getErrorMessage(err, 'Failed to load team'))
    } finally {
      setEditLoading(false)
    }
  }

  const handleSaveEdit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!editingTeam?.teamid) return

    const name = String(editForm.name || '').trim()
    const description = String(editForm.description || '')
    const administratorid = String(editForm.administratorid || '').trim()
    const businessunitid = String(editForm.businessunitid || '').trim()

    if (!name) {
      setEditError('Team name is required.')
      return
    }

    try {
      setEditSaving(true)
      setEditError(null)
      if (!instanceUrl) throw new Error('Dataverse instance URL is required.')
      const p = new URLSearchParams({ instanceUrl: modalInstanceUrl })
      const body: TeamMutationBody = { name, description }
      if (administratorid) body.administratorid = administratorid
      if (businessunitid) body.businessunitid = businessunitid

      const res = await fetch(`/api/power-platform/dataverse/teams/${editingTeam.teamid}?${p.toString()}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
      const j = await readJsonRecord(res)
      if (!res.ok) {
        const friendly = getDataverseErrorMessage(j)
        throw new Error(friendly || 'Update failed')
      }

      // Refresh list quickly
      try {
        const qp = new URLSearchParams({ instanceUrl: modalInstanceUrl, '$top': '100', '$orderby': 'name asc' })
        const listRes = await fetch(`/api/power-platform/dataverse/teams?${qp.toString()}`)
        const listJson = await readCollection<DataverseTeam>(listRes)
        if (listRes.ok && listJson?.value) {
          setLocalTeams(listJson.value)
          onTeamsUpdated?.(listJson.value)
        }
      } catch {
        // Best-effort refresh: the update succeeded; the list refreshes on the next load
      }

      setEditOpen(false)
      setEditingTeam(null)
    } catch (err) {
      setEditError(getErrorMessage(err, 'Update failed'))
    } finally {
      setEditSaving(false)
    }
  }

  const handleCreateTeam = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget
    const fd = new FormData(form)
    const name = String(fd.get('name') || '').trim()
    const teamtype = Number(fd.get('teamtype'))
    const azureId = String(fd.get('azureactivedirectoryobjectid') || '').trim()
    const description = String(fd.get('description') || '').trim()
    const businessunitid = String(fd.get('businessunitid') || '').trim()
    const administratorid = String(fd.get('administratorid') || '').trim()
    
    if (!name || Number.isNaN(teamtype) || !businessunitid || !administratorid) {
      setCreateError('Name, business unit, administrator, and team type are required.')
      return
    }
    if ((teamtype === 2 || teamtype === 3) && !azureId) {
      setCreateError('AAD group object id is required for AAD group team types.')
      return
    }
    
    try {
      setCreating(true)
      setCreateError(null)
      if (!instanceUrl) throw new Error('Dataverse instance URL is required.')
      const p = new URLSearchParams({ instanceUrl: modalInstanceUrl })
      
      // Preflight duplicate by name
      try {
        const dupParams = new URLSearchParams({ instanceUrl: modalInstanceUrl, '$select': 'teamid,name', '$top': '1' })
        const escaped = name.replaceAll("'", "''")
        dupParams.set('$filter', `name eq '${escaped}'`)
        const dupRes = await fetch(`/api/power-platform/dataverse/teams?${dupParams.toString()}`)
        const dupJson = await readCollection<DataverseTeam>(dupRes)
        if (dupRes.ok && Array.isArray(dupJson?.value) && dupJson.value.length > 0) {
          setCreating(false)
          setCreateError(`A team named "${name}" already exists.`)
          return
        }
      } catch {
        // Best-effort preflight: the create request below still rejects duplicates (412)
      }
      
      const body: TeamMutationBody = { name, teamtype }
      if (description) body.description = description
      if (businessunitid) body.businessunitid = businessunitid
      if (administratorid) body.administratorid = administratorid
      if (azureId) body.azureactivedirectoryobjectid = azureId
      
      const res = await fetch(`/api/power-platform/dataverse/teams?${p.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
      const j = await readJsonRecord(res)
      if (!res.ok) {
        const friendly = getDataverseErrorMessage(j)
        throw new Error(friendly || (res.status === 412 ? 'Duplicate detected. A team with this name may already exist.' : 'Create failed'))
      }
      
      if (form && typeof form.reset === 'function') form.reset()
      
      // Refresh list quickly
      try {
        const qp = new URLSearchParams({ instanceUrl: modalInstanceUrl, '$top': '100', '$orderby': 'name asc' })
        const listRes = await fetch(`/api/power-platform/dataverse/teams?${qp.toString()}`)
        const listJson = await readCollection<DataverseTeam>(listRes)
        if (listRes.ok && listJson?.value) {
          setLocalTeams(listJson.value)
          onTeamsUpdated?.(listJson.value)
          setCreateOpen(false)
          setCreating(false)
        } else {
          setCreateOpen(false)
          setCreating(false)
        }
      } catch {
        setCreateOpen(false)
        setCreating(false)
      }
    } catch (err) {
      setCreating(false)
      setCreateError(getErrorMessage(err, 'Create failed'))
    }
  }

  const handleDeleteTeam = async (team: DataverseTeam) => {
    const name = team.name || 'this team'
    const ok = await confirm({
      title: `Delete ${name}?`,
      description: `This permanently deletes the Dataverse team "${name}" from this environment and cannot be undone.`,
      destructive: true,
      confirmText: 'Delete',
    })
    if (!ok) return
    
    try {
      if (!instanceUrl) throw new Error('Dataverse instance URL is required.')
      const p = new URLSearchParams({ instanceUrl: modalInstanceUrl })
      const res = await fetch(`/api/power-platform/dataverse/teams/${team.teamid}?${p.toString()}`, { method: 'DELETE' })
      if (!res.ok) {
        const j = await readJsonRecord(res)
        throw new Error(getStringFieldFromRecord(j, 'error') || 'Delete failed')
      }
      
      const updated = localTeams.filter(x => x.teamid !== team.teamid)
      setLocalTeams(updated)
      onTeamDeleted?.(team.teamid)
    } catch (err) {
      showToast('error', `Delete team error: ${getErrorMessage(err)}`)
    }
  }

  const formatTeamType = (teamtype: number | undefined) => {
    switch (teamtype) {
      case 0: return 'Owner'
      case 1: return 'Access'
      case 2: return 'Microsoft Entra ID Security Group'
      case 3: return 'Microsoft Entra ID Office Group'
      default: return `Type ${teamtype}`
    }
  }

  // Sort and paginate teams
  const withCount: DataverseTeamWithCount[] = localTeams.map(t => {
    const count = teamCounts[t.teamid]
    return { ...t, _cnt: typeof count === 'number' ? count : 0 }
  })
  const total = withCount.length

  const teamColumns: DataTableColumn<DataverseTeamWithCount>[] = [
    {
      key: 'name',
      header: 'Name',
      sortable: true,
      sortValue: (t) => (t.name || '').toLowerCase(),
      exportValue: (t) => t.name ?? '',
      rowHeader: true,
      className: 'wrap-anywhere',
      cell: (t) => t.name || '-',
    },
    { key: 'teamtype', header: 'Team Type', exportValue: (t) => formatTeamType(t.teamtype), cell: (t) => formatTeamType(t.teamtype) },
    {
      key: 'members',
      header: 'Members',
      numeric: true,
      sortable: true,
      sortValue: (t) => t._cnt,
      cell: (t) => (t._cnt > 0 ? (
        <button
          type="button"
          className="text-(--portal-standard-info-text) hover:underline"
          onClick={() => {
            handleClose()
            if (envKey && instanceUrl) void onOpenMembersModal?.(envKey, t, instanceUrl)
          }}
          title="View members"
        >
          {t._cnt}
        </button>
      ) : '0'),
    },
    {
      key: 'administrator',
      header: 'Administrator',
      exportValue: (t) => [t._adminuser?.fullname, t._adminuser?.email].filter(Boolean).join(' '),
      className: 'wrap-anywhere',
      cell: (t) => (
        <>
          {t._adminuser?.fullname || '-'}
          {t._adminuser?.email && (
            <div className="text-xs text-(--portal-standard-muted)">{t._adminuser.email}</div>
          )}
        </>
      ),
    },
    {
      key: 'modifiedon',
      header: 'Modified',
      sortable: true,
      sortValue: (t) => (t.modifiedon ? new Date(t.modifiedon).getTime() : 0),
      exportValue: (t) => t.modifiedon ?? '',
      cell: (t) => <DateTime value={t.modifiedon} fallback="-" />,
    },
    {
      key: 'actions',
      header: 'Actions',
      exportable: false,
      cell: (t) => (
        <>
          {onOpenRolesModal && (
            <button
              type="button"
              className="inline-flex items-center gap-1 px-2 py-1 rounded border text-xs mr-2 hover:bg-(--portal-standard-border)/30 disabled:opacity-50 disabled:cursor-not-allowed"
              title={t.teamtype === 1 ? 'Access teams cannot hold security roles' : 'View and change security roles'}
              disabled={t.teamtype === 1 || !instanceUrl}
              onClick={() => {
                if (!instanceUrl) return
                handleClose()
                onOpenRolesModal(t, instanceUrl)
              }}
            >
              Roles<span className="sr-only"> for {t.name || 'team'}</span>
            </button>
          )}
          <button
            type="button"
            className="inline-flex items-center gap-1 px-2 py-1 rounded border text-xs mr-2 hover:bg-(--portal-standard-border)/30"
            title="Edit team"
            onClick={() => openEdit(t)}
          >
            Edit<span className="sr-only"> {t.name || 'team'}</span>
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-1 px-2 py-1 rounded border text-xs hover:bg-(--portal-standard-danger-bg)"
            title="Delete team"
            onClick={() => handleDeleteTeam(t)}
          >
            <TrashIcon className="h-4 w-4 text-(--portal-standard-danger-text)" aria-hidden="true" />
            <span className="sr-only">Delete{` ${t.name || 'team'}`}</span>
          </button>
        </>
      ),
    },
  ]

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) handleClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="w-full max-w-5xl rounded-lg bg-(--portal-standard-panel) shadow-xl"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-(--portal-standard-border)">
          <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
            {title}
          </DialogTitle>
          <button
            type="button"
            className="px-2 py-1 text-sm rounded border"
            onClick={handleClose}
            aria-label="Close"
          >
            Close
          </button>
        </div>
        
        <div className="p-4 max-h-[75vh] overflow-y-auto">
          <div className="mb-3 flex items-center gap-2">
            <button
              type="button"
              className="px-3 py-1.5 rounded bg-emerald-700 hover:bg-emerald-600 text-white text-xs"
              onClick={() => {
                setCreateOpen(!createOpen)
                setCreateError(null)
              }}
            >
              {createOpen ? 'Cancel' : 'Create team'}
            </button>
          </div>
          
          {createOpen ? (
            <form
              className="mb-4 grid grid-cols-1 md:grid-cols-2 gap-3 items-end"
              onSubmit={handleCreateTeam}
            >
              <div className="flex flex-col gap-1">
                <label htmlFor={`${fieldId}-team-name`} className="text-xs text-(--portal-standard-muted)">Team name *</label>
                <input id={`${fieldId}-team-name`} name="name" aria-label="Team name" placeholder="Choose a name for your team" className="px-2 py-1 border rounded text-(--portal-standard-text) bg-(--portal-standard-panel) placeholder:text-(--portal-standard-muted)" required />
              </div>
              
              <div className="flex flex-col gap-1">
                <label htmlFor={`${fieldId}-team-description`} className="text-xs text-(--portal-standard-muted)">Description</label>
                <input id={`${fieldId}-team-description`} name="description" placeholder="Add a team description" className="px-2 py-1 border rounded text-(--portal-standard-text) bg-(--portal-standard-panel) placeholder:text-(--portal-standard-muted)" />
              </div>
              
              <div className="flex flex-col gap-1">
                <label htmlFor={`${fieldId}-business-unit`} className="text-xs text-(--portal-standard-muted)">Business unit *</label>
                <div className="flex gap-2">
                  <input 
                    aria-label="Search business units"
                    name="businessunit_query" 
                    placeholder="Search BU by name" 
                    className="px-2 py-1 border rounded flex-1 text-(--portal-standard-text) bg-(--portal-standard-panel) placeholder:text-(--portal-standard-muted)" 
                    onChange={(e) => {
                      const q = e.currentTarget.value.trim()
                      if (buSearchTimer.current) clearTimeout(buSearchTimer.current)
                      if (q.length < 2) {
                        setBuLoading(false)
                        return
                      }
                      setBuLoading(true)
                      buSearchTimer.current = setTimeout(async () => {
                        try {
                          const qp = new URLSearchParams({ instanceUrl: modalInstanceUrl, '$top': '10' })
                          qp.set('$filter', `contains(name,'${q.replaceAll("'", "''")}')`)
                          const res = await fetch(`/api/power-platform/dataverse/businessunits?${qp.toString()}`)
                          const j = await readCollection<BusinessUnit>(res)
                          if (j?.value) setBuOptions(j.value)
                          setBuLoading(false)
                        } catch {
                          setBuLoading(false)
                        }
                      }, 300)
                    }} 
                  />
                  {buLoading && (
                    <div className="animate-spin rounded-full h-4 w-4 border-2 border-(--portal-standard-success-text) border-t-transparent self-center" aria-label="Loading business units" />
                  )}
                  <select id={`${fieldId}-business-unit`} name="businessunitid" className="px-2 py-1 border rounded min-w-[12rem] text-black dark:text-(--portal-standard-text) bg-(--portal-standard-panel) border-(--portal-standard-border) focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-(--portal-standard-success-text)" required>
                    <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" value="">Select BU…</option>
                    {[...buOptions].sort((a, b) => (a.name || '').localeCompare(b.name || '')).map(bu => (
                      <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" key={bu.businessunitid} value={bu.businessunitid}>{bu.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              
              <div className="flex flex-col gap-1">
                <label htmlFor={`${fieldId}-administrator`} className="text-xs text-(--portal-standard-muted)">Administrator *</label>
                <div className="flex gap-2">
                  <input 
                    aria-label="Search administrators"
                    name="admin_query" 
                    placeholder="Search for administrator" 
                    className="px-2 py-1 border rounded flex-1 text-(--portal-standard-text) bg-(--portal-standard-panel) placeholder:text-(--portal-standard-muted)" 
                    onFocus={async () => {
                      if (adminOptions.length) return
                      try {
                        setAdminLoading(true)
                        const qp = new URLSearchParams({ instanceUrl: modalInstanceUrl, '$select': 'systemuserid,fullname,internalemailaddress', '$top': '10', '$orderby': 'fullname asc' })
                        const res = await fetch(`/api/power-platform/dataverse/systemusers?${qp.toString()}`)
                        const j = await readCollection<SystemUser>(res)
                        if (j?.value) setAdminOptions(j.value)
                        setAdminLoading(false)
                      } catch (err) {
                        setAdminError(getErrorMessage(err, 'Failed to load users'))
                        setAdminLoading(false)
                      }
                    }} 
                    onChange={(e) => {
                      const q = e.currentTarget.value.trim()
                      if (adminSearchTimer.current) clearTimeout(adminSearchTimer.current)
                      if (q.length < 2) {
                        setAdminLoading(false)
                        return
                      }
                      setAdminLoading(true)
                      adminSearchTimer.current = setTimeout(async () => {
                        try {
                          const qp = new URLSearchParams({ instanceUrl: modalInstanceUrl, '$select': 'systemuserid,fullname,internalemailaddress', '$top': '10' })
                          qp.set('$filter', `contains(fullname,'${q.replaceAll("'", "''")}')`)
                          const res = await fetch(`/api/power-platform/dataverse/systemusers?${qp.toString()}`)
                          const j = await readCollection<SystemUser>(res)
                          if (j?.value) setAdminOptions(j.value)
                          setAdminLoading(false)
                        } catch (err) {
                          setAdminError(getErrorMessage(err, 'Failed to search users'))
                          setAdminLoading(false)
                        }
                      }, 300)
                    }} 
                  />
                  {adminLoading && (
                    <div className="animate-spin rounded-full h-4 w-4 border-2 border-(--portal-standard-success-text) border-t-transparent self-center" aria-label="Loading administrators" />
                  )}
                  <select id={`${fieldId}-administrator`} name="administratorid" className="px-2 py-1 border rounded min-w-[12rem] text-black dark:text-(--portal-standard-text) bg-(--portal-standard-panel) border-(--portal-standard-border) focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-(--portal-standard-success-text)" required>
                    <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" value="">Select admin…</option>
                    {[...adminOptions].sort((a, b) => (a.fullname || '').localeCompare(b.fullname || '')).map(u => (
                      <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" key={u.systemuserid} value={u.systemuserid}>{u.fullname}{u.internalemailaddress ? ` (${u.internalemailaddress})` : ''}</option>
                    ))}
                  </select>
                  {adminError && (
                    <div className="text-xs text-(--portal-standard-danger-text)">{adminError}</div>
                  )}
                </div>
              </div>
              
              <div className="flex flex-col gap-1">
                <label htmlFor={`${fieldId}-team-type`} className="text-xs text-(--portal-standard-muted)">Team type *</label>
                <select 
                  id={`${fieldId}-team-type`}
                  name="teamtype" 
                  className="px-2 py-1 border rounded text-black dark:text-(--portal-standard-text) bg-(--portal-standard-panel) border-(--portal-standard-border) focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-(--portal-standard-success-text)" 
                  required 
                  onChange={(e) => {
                    setTeamtypeSel(Number(e.target.value) || 0)
                    setAzureGroupOptions([])
                  }}
                >
                  <option value="0">Owner</option>
                  <option value="1">Access</option>
                  <option value="2">Microsoft Entra ID Security Group</option>
                  <option value="3">Microsoft Entra ID Office Group</option>
                </select>
              </div>
              
              {(teamtypeSel === 2 || teamtypeSel === 3) && (
                <div className="flex flex-col gap-1 md:col-span-2">
                  <label htmlFor={`${fieldId}-aad-group`} className="text-xs text-(--portal-standard-muted)">AAD group (required for type 2/3)</label>
                  <div className="flex gap-2">
                    <input
                      aria-label="Search Microsoft Entra groups"
                      name="aad_group_query"
                      placeholder={`Search ${teamtypeSel === 2 ? 'Security' : 'Microsoft 365'} groups`}
                      className="px-2 py-1 border rounded flex-1 text-(--portal-standard-text) bg-(--portal-standard-panel) placeholder:text-(--portal-standard-muted)"
                      onFocus={async () => {
                        if (azureGroupOptions.length) return
                        try {
                          setGroupLoading(true)
                          const type = teamtypeSel === 2 ? 'Security' : 'Microsoft365'
                          const qp = new URLSearchParams({ type, top: '10' })
                          const res = await fetch(`/api/graph/groups?${qp.toString()}`)
                          if (!res.ok) {
                            const j = await readJsonRecord(res)
                            throw new Error(getStringFieldFromRecord(j, 'error') || `HTTP ${res.status}`)
                          }
                          const j = await readCollection<AzureGroup>(res)
                          if (j?.value) setAzureGroupOptions(j.value)
                          setGroupLoading(false)
                        } catch (err) {
                          setGroupError(getErrorMessage(err, 'Failed to load groups'))
                          setGroupLoading(false)
                        }
                      }}
                      onChange={(e) => {
                        const q = e.currentTarget.value.trim()
                        if (groupSearchTimer.current) clearTimeout(groupSearchTimer.current)
                        if (q.length < 2) {
                          setGroupLoading(false)
                          return
                        }
                        setGroupLoading(true)
                        groupSearchTimer.current = setTimeout(async () => {
                          try {
                            const type = teamtypeSel === 2 ? 'Security' : 'Microsoft365'
                            const qp = new URLSearchParams({ type, top: '10' })
                            qp.set('q', q)
                            const res = await fetch(`/api/graph/groups?${qp.toString()}`)
                            if (!res.ok) {
                              const j = await readJsonRecord(res)
                              throw new Error(getStringFieldFromRecord(j, 'error') || `HTTP ${res.status}`)
                            }
                            const j = await readCollection<AzureGroup>(res)
                            if (j?.value) setAzureGroupOptions(j.value)
                            setGroupLoading(false)
                          } catch (err) {
                            setGroupError(getErrorMessage(err, 'Failed to search groups'))
                            setGroupLoading(false)
                          }
                        }, 300)
                      }}
                    />
                    {groupLoading && (
                      <div className="animate-spin rounded-full h-4 w-4 border-2 border-(--portal-standard-success-text) border-t-transparent self-center" aria-label="Loading groups" />
                    )}
                    <select id={`${fieldId}-aad-group`} name="azureactivedirectoryobjectid" className="px-2 py-1 border rounded min-w-[16rem] text-black dark:text-(--portal-standard-text) bg-(--portal-standard-panel) border-(--portal-standard-border) focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-(--portal-standard-success-text)">
                      <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" value="">Select a group…</option>
                      {[...azureGroupOptions].sort((a, b) => (a.displayName || '').localeCompare(b.displayName || '')).map(g => (
                        <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" key={g.id} value={g.id}>
                          {g.displayName} {Array.isArray(g.groupTypes) && g.groupTypes.includes('Unified') ? '(Microsoft 365)' : (g.securityEnabled ? '(Security)' : '')}
                        </option>
                      ))}
                    </select>
                    {groupError && (
                      <div className="text-xs text-(--portal-standard-danger-text)">{groupError}</div>
                    )}
                  </div>
                </div>
              )}
              
              <div className="md:col-span-2 flex items-center gap-2">
                <button type="submit" disabled={creating} className="px-3 py-1.5 rounded bg-emerald-700 text-white disabled:opacity-50">
                  {creating ? 'Creating…' : 'Create'}
                </button>
                {createError && (
                  <span className="text-xs text-(--portal-standard-danger-text)">{createError}</span>
                )}
              </div>
            </form>
          ) : null}

          {editOpen ? (
            <form
              className="mb-4 grid grid-cols-1 md:grid-cols-2 gap-3 items-end"
              onSubmit={handleSaveEdit}
            >
              <div className="md:col-span-2 text-sm text-(--portal-standard-text) font-medium">
                Edit team{editingTeam?.name ? ` – ${editingTeam.name}` : ''}
              </div>

              {editLoading ? (
                <div className="md:col-span-2 text-sm text-(--portal-standard-muted)">Loading…</div>
              ) : (
                <>
                  <div className="flex flex-col gap-1">
                    <label htmlFor={`${fieldId}-edit-team-name`} className="text-xs text-(--portal-standard-muted)">Team name *</label>
                    <input
                      id={`${fieldId}-edit-team-name`}
                      value={editForm.name}
                      onChange={(e) => setEditForm(prev => ({ ...prev, name: e.currentTarget.value }))}
                      placeholder="Team name"
                      className="px-2 py-1 border rounded text-(--portal-standard-text) bg-(--portal-standard-panel) placeholder:text-(--portal-standard-muted)"
                      required
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor={`${fieldId}-edit-description`} className="text-xs text-(--portal-standard-muted)">Description</label>
                    <input
                      id={`${fieldId}-edit-description`}
                      value={editForm.description}
                      onChange={(e) => setEditForm(prev => ({ ...prev, description: e.currentTarget.value }))}
                      placeholder="Description"
                      className="px-2 py-1 border rounded text-(--portal-standard-text) bg-(--portal-standard-panel) placeholder:text-(--portal-standard-muted)"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor={`${fieldId}-edit-business-unit`} className="text-xs text-(--portal-standard-muted)">Change business unit (optional)</label>
                    <div className="flex gap-2">
                      <input
                        aria-label="Search business units for change"
                        name="edit_businessunit_query"
                        placeholder="Search BU by name"
                        className="px-2 py-1 border rounded flex-1 text-(--portal-standard-text) bg-(--portal-standard-panel) placeholder:text-(--portal-standard-muted)"
                        onChange={(e) => {
                          const q = e.currentTarget.value.trim()
                          if (buSearchTimer.current) clearTimeout(buSearchTimer.current)
                          if (q.length < 2) {
                            setBuLoading(false)
                            return
                          }
                          setBuLoading(true)
                          buSearchTimer.current = setTimeout(async () => {
                            try {
                              const qp = new URLSearchParams({ instanceUrl: modalInstanceUrl, '$top': '10' })
                              qp.set('$filter', `contains(name,'${q.replaceAll("'", "''")}')`)
                              const res = await fetch(`/api/power-platform/dataverse/businessunits?${qp.toString()}`)
                              const j = await readCollection<BusinessUnit>(res)
                              if (j?.value) setBuOptions(j.value)
                              setBuLoading(false)
                            } catch {
                              setBuLoading(false)
                            }
                          }, 300)
                        }}
                      />
                      {buLoading && (
                        <div className="animate-spin rounded-full h-4 w-4 border-2 border-(--portal-standard-success-text) border-t-transparent self-center" aria-label="Loading business units" />
                      )}
                      <select
                        id={`${fieldId}-edit-business-unit`}
                        value={editForm.businessunitid}
                        onChange={(e) => setEditForm(prev => ({ ...prev, businessunitid: e.target.value }))}
                        className="px-2 py-1 border rounded min-w-[12rem] text-black dark:text-(--portal-standard-text) bg-(--portal-standard-panel) border-(--portal-standard-border) focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-(--portal-standard-success-text)"
                      >
                        <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" value="">No change…</option>
                        {[...buOptions].sort((a, b) => (a.name || '').localeCompare(b.name || '')).map(bu => (
                          <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" key={bu.businessunitid} value={bu.businessunitid}>{bu.name}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor={`${fieldId}-edit-administrator`} className="text-xs text-(--portal-standard-muted)">Change administrator (optional)</label>
                    <div className="flex gap-2">
                      <input
                        aria-label="Search administrators for change"
                        name="edit_admin_query"
                        placeholder="Search for administrator"
                        className="px-2 py-1 border rounded flex-1 text-(--portal-standard-text) bg-(--portal-standard-panel) placeholder:text-(--portal-standard-muted)"
                        onFocus={async () => {
                          if (adminOptions.length) return
                          try {
                            setAdminLoading(true)
                            const qp = new URLSearchParams({ instanceUrl: modalInstanceUrl, '$select': 'systemuserid,fullname,internalemailaddress', '$top': '10', '$orderby': 'fullname asc' })
                            const res = await fetch(`/api/power-platform/dataverse/systemusers?${qp.toString()}`)
                            const j = await readCollection<SystemUser>(res)
                            if (j?.value) setAdminOptions(j.value)
                            setAdminLoading(false)
                          } catch (err) {
                            setAdminError(getErrorMessage(err, 'Failed to load users'))
                            setAdminLoading(false)
                          }
                        }}
                        onChange={(e) => {
                          const q = e.currentTarget.value.trim()
                          if (adminSearchTimer.current) clearTimeout(adminSearchTimer.current)
                          if (q.length < 2) {
                            setAdminLoading(false)
                            return
                          }
                          setAdminLoading(true)
                          adminSearchTimer.current = setTimeout(async () => {
                            try {
                              const qp = new URLSearchParams({ instanceUrl: modalInstanceUrl, '$select': 'systemuserid,fullname,internalemailaddress', '$top': '10' })
                              qp.set('$filter', `contains(fullname,'${q.replaceAll("'", "''")}')`)
                              const res = await fetch(`/api/power-platform/dataverse/systemusers?${qp.toString()}`)
                              const j = await readCollection<SystemUser>(res)
                              if (j?.value) setAdminOptions(j.value)
                              setAdminLoading(false)
                            } catch (err) {
                              setAdminError(getErrorMessage(err, 'Failed to search users'))
                              setAdminLoading(false)
                            }
                          }, 300)
                        }}
                      />
                      {adminLoading && (
                        <div className="animate-spin rounded-full h-4 w-4 border-2 border-(--portal-standard-success-text) border-t-transparent self-center" aria-label="Loading administrators" />
                      )}
                      <select
                        id={`${fieldId}-edit-administrator`}
                        value={editForm.administratorid}
                        onChange={(e) => setEditForm(prev => ({ ...prev, administratorid: e.target.value }))}
                        className="px-2 py-1 border rounded min-w-[12rem] text-black dark:text-(--portal-standard-text) bg-(--portal-standard-panel) border-(--portal-standard-border) focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-(--portal-standard-success-text)"
                      >
                        <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" value="">No change…</option>
                        {[...adminOptions].sort((a, b) => (a.fullname || '').localeCompare(b.fullname || '')).map(u => (
                          <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" key={u.systemuserid} value={u.systemuserid}>{u.fullname}{u.internalemailaddress ? ` (${u.internalemailaddress})` : ''}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="md:col-span-2 flex items-center gap-2">
                    <button type="submit" disabled={editSaving} className="px-3 py-1.5 rounded bg-emerald-700 text-white disabled:opacity-50">
                      {editSaving ? 'Saving…' : 'Save changes'}
                    </button>
                    <button
                      type="button"
                      className="px-3 py-1.5 rounded border"
                      onClick={() => {
                        setEditOpen(false)
                        setEditingTeam(null)
                        setEditError(null)
                      }}
                      disabled={editSaving}
                    >
                      Cancel
                    </button>
                    {editError && (
                      <span className="text-xs text-(--portal-standard-danger-text)">{editError}</span>
                    )}
                  </div>
                </>
              )}
            </form>
          ) : null}
          
          {total === 0 ? (
            <div className="text-sm text-(--portal-standard-muted)">No teams found.</div>
          ) : (
            <ClientDataTable<DataverseTeamWithCount>
              caption="Teams"
              columns={teamColumns}
              rows={withCount}
              getRowKey={(t, i) => t.teamid || String(i)}
              searchLabel="Search teams"
              searchPlaceholder="Search by team name or administrator..."
              searchValue={(t) => `${t.name || ''} ${t._adminuser?.fullname || ''} ${t._adminuser?.email || ''}`}
              defaultSort={{ key: 'name', direction: 'asc' }}
              pageSize={10}
              exportFileName="teams"
              emptyMessage="No teams match your search."
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
