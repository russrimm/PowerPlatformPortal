'use client'

import { useState, useEffect, useCallback } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

interface Relationship {
  schemaName: string
  displayName: string
  referencedEntity?: string
  referencedAttribute?: string
  referencingEntity?: string
  referencingAttribute?: string
  entity1?: string
  entity2?: string
  intersectEntity?: string
  relationshipType: string
  isManaged: boolean
  isCustomizable: boolean
}

interface RelationshipsData {
  logicalName: string
  schemaName: string
  displayName: string
  relationships: {
    oneToMany: Relationship[]
    manyToOne: Relationship[]
    manyToMany: Relationship[]
  }
}

type RelationshipKind = 'manyToOne' | 'oneToMany' | 'manyToMany'

const RELATIONSHIP_LABELS: Record<RelationshipKind, string> = {
  manyToOne: 'Many-to-one',
  oneToMany: 'One-to-many',
  manyToMany: 'Many-to-many',
}

function relatedTableOf(rel: Relationship, type: RelationshipKind, logicalName: string) {
  if (type === 'manyToOne') return rel.referencedEntity || ''
  if (type === 'oneToMany') return rel.referencingEntity || ''
  return rel.entity1 === logicalName ? rel.entity2 || '' : rel.entity1 || ''
}

function buildRelationshipColumns(type: RelationshipKind, logicalName: string): DataTableColumn<Relationship>[] {
  return [
    { key: 'displayName', header: 'Display Name', rowHeader: true, className: 'wrap-anywhere', exportValue: (rel) => rel.displayName ?? '', cell: (rel) => rel.displayName },
    { key: 'schemaName', header: 'Name', className: 'font-mono wrap-anywhere', cell: (rel) => rel.schemaName },
    {
      key: 'relatedTable',
      header: 'Related Table',
      className: 'font-mono wrap-anywhere',
      exportValue: (rel) => relatedTableOf(rel, type, logicalName),
      cell: (rel) => relatedTableOf(rel, type, logicalName),
    },
    { key: 'relationshipType', header: 'Relationship Type', cell: (rel) => rel.relationshipType },
    { key: 'managed', header: 'Managed', cell: (rel) => (rel.isManaged ? 'Yes' : 'No') },
    { key: 'customizable', header: 'Customizable', cell: (rel) => (rel.isCustomizable ? 'Yes' : 'No') },
  ]
}

interface RelationshipsModalProps {
  instanceUrl: string
  logicalName: string
  displayName: string
  onClose: () => void
}

export default function RelationshipsModal({ 
  instanceUrl, 
  logicalName, 
  displayName, 
  onClose 
}: RelationshipsModalProps) {
  const [data, setData] = useState<RelationshipsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<'manyToOne' | 'oneToMany' | 'manyToMany'>('manyToOne')
  const [showCreateForm, setShowCreateForm] = useState(false)
  const [showUpdateForm, setShowUpdateForm] = useState(false)
  const [createPayload, setCreatePayload] = useState('')
  const [updatePayload, setUpdatePayload] = useState('')
  const [updateSchemaName, setUpdateSchemaName] = useState('')
  const [publishLogicalNames, setPublishLogicalNames] = useState('')
  const [createPublish, setCreatePublish] = useState(true)
  const [updatePublish, setUpdatePublish] = useState(true)
  const [actionLoading, setActionLoading] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionSuccess, setActionSuccess] = useState<string | null>(null)

  const fetchRelationships = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)

      const params = new URLSearchParams({
        instanceUrl,
        logicalName
      })

      const response = await fetch(`/api/power-platform/dataverse/table-relationships?${params}`)

      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(errorData.error || 'Failed to fetch relationships')
      }

      const relationshipsData = await response.json()
      setData(relationshipsData)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [instanceUrl, logicalName])

  useEffect(() => {
    fetchRelationships()
  }, [fetchRelationships])

  const parsePublishNames = () =>
    publishLogicalNames
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)

  const handleCreateRelationship = async () => {
    setActionError(null)
    setActionSuccess(null)

    let payload: unknown
    try {
      payload = createPayload ? JSON.parse(createPayload) : null
    } catch {
      setActionError('Invalid JSON payload')
      return
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      setActionError('Payload must be a JSON object')
      return
    }

    setActionLoading(true)
    try {
      const response = await fetch('/api/power-platform/dataverse/relationship-definition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          data: payload,
          publish: createPublish,
          publishLogicalNames: parsePublishNames(),
        }),
      })

      const json = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(json?.error || 'Failed to create relationship')
      }

      setActionSuccess('Relationship created successfully')
      setCreatePayload('')
      await fetchRelationships()
    } catch (err: any) {
      setActionError(err?.message || 'Failed to create relationship')
    } finally {
      setActionLoading(false)
    }
  }

  const handleUpdateRelationship = async () => {
    setActionError(null)
    setActionSuccess(null)

    if (!updateSchemaName.trim()) {
      setActionError('Schema name is required')
      return
    }

    let payload: unknown
    try {
      payload = updatePayload ? JSON.parse(updatePayload) : null
    } catch {
      setActionError('Invalid JSON payload')
      return
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      setActionError('Payload must be a JSON object')
      return
    }

    setActionLoading(true)
    try {
      const response = await fetch('/api/power-platform/dataverse/relationship-definition', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          schemaName: updateSchemaName.trim(),
          data: payload,
          publish: updatePublish,
          publishLogicalNames: parsePublishNames(),
        }),
      })

      const json = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(json?.error || 'Failed to update relationship')
      }

      setActionSuccess('Relationship updated successfully')
      setUpdatePayload('')
      await fetchRelationships()
    } catch (err: any) {
      setActionError(err?.message || 'Failed to update relationship')
    } finally {
      setActionLoading(false)
    }
  }

  const renderRelationshipsTable = (relationships: Relationship[], type: RelationshipKind) => {
    const label = RELATIONSHIP_LABELS[type]
    return (
      <div className="overflow-auto max-h-125">
        <DataTable<Relationship>
          caption={`${label} relationships`}
          columns={buildRelationshipColumns(type, logicalName)}
          rows={relationships}
          getRowKey={(rel) => rel.schemaName}
          emptyMessage={`No ${label} relationships found`}
        />
      </div>
    )
  }

  const getActiveRelationships = () => {
    if (!data) return []
    
    switch (activeTab) {
      case 'manyToOne':
        return data.relationships.manyToOne
      case 'oneToMany':
        return data.relationships.oneToMany
      case 'manyToMany':
        return data.relationships.manyToMany
      default:
        return []
    }
  }

  const getTotalCount = () => {
    if (!data) return 0
    return data.relationships.manyToOne.length + 
           data.relationships.oneToMany.length + 
           data.relationships.manyToMany.length
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !actionLoading) onClose() }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="bg-white rounded-lg shadow-xl flex flex-col"
        onEscapeKeyDown={(event) => { if (actionLoading) event.preventDefault() }}
        onInteractOutside={(event) => { if (actionLoading) event.preventDefault() }}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-(--portal-standard-border) flex justify-between items-center">
          <DialogTitle className="text-xl font-semibold text-(--portal-standard-text)">
            Relationships - {displayName}
          </DialogTitle>
          <button
            onClick={onClose}
            className="text-(--portal-standard-muted) hover:text-(--portal-standard-muted) transition-colors"
            aria-label="Close relationships modal"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Actions */}
        <div className="px-6 py-3 border-b border-(--portal-standard-border) bg-(--portal-standard-surface)">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowCreateForm((prev) => !prev)}
              className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-border) bg-white hover:bg-(--portal-standard-border)/30"
            >
              {showCreateForm ? 'Hide Create Relationship' : 'Create Relationship'}
            </button>
            <button
              type="button"
              onClick={() => setShowUpdateForm((prev) => !prev)}
              className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-border) bg-white hover:bg-(--portal-standard-border)/30"
            >
              {showUpdateForm ? 'Hide Update Relationship' : 'Update Relationship'}
            </button>
            <span className="text-xs text-(--portal-standard-muted)">Use RelationshipDefinitions payloads from Microsoft Learn.</span>
          </div>
          <div className="mt-2">
            <input
              aria-label="Publish entities"
              type="text"
              value={publishLogicalNames}
              onChange={(e) => setPublishLogicalNames(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-(--portal-standard-border) rounded"
              placeholder="Publish entities (comma-separated logical names, optional)"
            />
          </div>
          {showCreateForm && (
            <div className="mt-3 rounded border border-(--portal-standard-border) bg-white p-3">
              <div className="text-xs text-(--portal-standard-muted) mb-2">Create relationship definition payload.</div>
              <textarea
                aria-label="Create relationship definition payload"
                value={createPayload}
                onChange={(e) => setCreatePayload(e.target.value)}
                rows={6}
                className="w-full px-3 py-2 text-xs font-mono border border-(--portal-standard-border) rounded"
                placeholder='{"SchemaName":"new_relationship","RelationshipType":"OneToMany","ReferencedEntity":"account","ReferencingEntity":"new_child","ReferencingAttribute":"new_parentid"}'
              />
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-(--portal-standard-text)">
                  <input
                    aria-label="Publish after create"
                    type="checkbox"
                    checked={createPublish}
                    onChange={(e) => setCreatePublish(e.target.checked)}
                    className="rounded border-(--portal-standard-border)"
                  />
                  Publish after create
                </label>
                <button
                  type="button"
                  onClick={handleCreateRelationship}
                  disabled={actionLoading}
                  className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-info-text) text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) disabled:opacity-60"
                >
                  {actionLoading ? 'Creating...' : 'Create Relationship'}
                </button>
              </div>
            </div>
          )}
          {showUpdateForm && (
            <div className="mt-3 rounded border border-(--portal-standard-border) bg-white p-3">
              <div className="text-xs text-(--portal-standard-muted) mb-2">Update relationship definition payload.</div>
              <input
                aria-label="Relationship schema name"
                type="text"
                value={updateSchemaName}
                onChange={(e) => setUpdateSchemaName(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-(--portal-standard-border) rounded mb-2"
                placeholder="Relationship schema name (e.g., new_relationship)"
              />
              <textarea
                aria-label="Update relationship definition payload"
                value={updatePayload}
                onChange={(e) => setUpdatePayload(e.target.value)}
                rows={6}
                className="w-full px-3 py-2 text-xs font-mono border border-(--portal-standard-border) rounded"
                placeholder='{"DisplayName":{"LocalizedLabels":[{"Label":"Updated Relationship","LanguageCode":1033}]}}'
              />
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-(--portal-standard-text)">
                  <input
                    aria-label="Publish after update"
                    type="checkbox"
                    checked={updatePublish}
                    onChange={(e) => setUpdatePublish(e.target.checked)}
                    className="rounded border-(--portal-standard-border)"
                  />
                  Publish after update
                </label>
                <button
                  type="button"
                  onClick={handleUpdateRelationship}
                  disabled={actionLoading}
                  className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-info-text) text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) disabled:opacity-60"
                >
                  {actionLoading ? 'Updating...' : 'Update Relationship'}
                </button>
              </div>
            </div>
          )}
          {actionError && (
            <div className="mt-2 text-xs text-(--portal-standard-danger-text)">{actionError}</div>
          )}
          {actionSuccess && (
            <div className="mt-2 text-xs text-(--portal-standard-success-text)">{actionSuccess}</div>
          )}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-hidden flex flex-col">
          {loading ? (
            <div className="flex items-center justify-center h-full">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-(--portal-standard-info-text)"></div>
            </div>
          ) : error ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center">
                <div className="text-(--portal-standard-danger-text) mb-2">Error loading relationships</div>
                <div className="text-sm text-(--portal-standard-muted)">{error}</div>
              </div>
            </div>
          ) : data ? (
            <>
              {/* Tabs */}
              <div className="border-b border-(--portal-standard-border) px-6">
                <div className="flex space-x-8">
                  <button
                    onClick={() => setActiveTab('manyToOne')}
                    className={`py-4 px-1 border-b-2 font-medium text-sm ${
                      activeTab === 'manyToOne'
                        ? 'border-(--portal-standard-info-text) text-(--portal-standard-info-text)'
                        : 'border-transparent text-(--portal-standard-muted) hover:text-(--portal-standard-text) hover:border-(--portal-standard-border)'
                    }`}
                  >
                    Many-to-one ({data.relationships.manyToOne.length})
                  </button>
                  <button
                    onClick={() => setActiveTab('oneToMany')}
                    className={`py-4 px-1 border-b-2 font-medium text-sm ${
                      activeTab === 'oneToMany'
                        ? 'border-(--portal-standard-info-text) text-(--portal-standard-info-text)'
                        : 'border-transparent text-(--portal-standard-muted) hover:text-(--portal-standard-text) hover:border-(--portal-standard-border)'
                    }`}
                  >
                    One-to-many ({data.relationships.oneToMany.length})
                  </button>
                  <button
                    onClick={() => setActiveTab('manyToMany')}
                    className={`py-4 px-1 border-b-2 font-medium text-sm ${
                      activeTab === 'manyToMany'
                        ? 'border-(--portal-standard-info-text) text-(--portal-standard-info-text)'
                        : 'border-transparent text-(--portal-standard-muted) hover:text-(--portal-standard-text) hover:border-(--portal-standard-border)'
                    }`}
                  >
                    Many-to-many ({data.relationships.manyToMany.length})
                  </button>
                </div>
              </div>

              {/* Table */}
              <div className="flex-1 overflow-hidden p-6">
                {renderRelationshipsTable(getActiveRelationships(), activeTab)}
              </div>

              {/* Footer */}
              <div className="px-6 py-4 border-t border-(--portal-standard-border) bg-(--portal-standard-surface)">
                <div className="text-sm text-(--portal-standard-muted)">
                  Total relationships: {getTotalCount()}
                </div>
              </div>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
