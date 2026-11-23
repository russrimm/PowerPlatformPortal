'use client'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import DateTime from '@/app/components/DateTime'

interface ConnectorDetails {
  name?: string
  properties?: {
    displayName?: string
    publisher?: string
    description?: string
    iconUri?: string
    tier?: string
    apiVersion?: string
    isCustomApi?: boolean
    createdTime?: string
    changedTime?: string
    capabilities?: string[]
    metadata?: {
      brandColor?: string
      source?: string
      allowSharing?: boolean
    }
    swagger?: {
      info?: {
        contact?: {
          name?: string
          email?: string
          url?: string
        }
      }
    }
  }
}

interface ConnectorDetailsModalState {
  open: boolean
  connector?: any
  details?: ConnectorDetails | null
  loading?: boolean
  error?: string | null
}

interface ConnectorDetailsModalProps {
  modal: ConnectorDetailsModalState
  setModal: (state: ConnectorDetailsModalState | ((prev: ConnectorDetailsModalState) => ConnectorDetailsModalState)) => void
}

const CLOSED_MODAL_STATE: ConnectorDetailsModalState = {
  open: false,
  connector: null,
  details: null,
  loading: false,
  error: null,
}

export default function ConnectorDetailsModal({
  modal,
  setModal
}: ConnectorDetailsModalProps) {
  if (!modal.open) return null

  return (
    <Dialog open={modal.open} onOpenChange={(open) => { if (!open) setModal(CLOSED_MODAL_STATE) }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        className="rounded-lg bg-(--portal-standard-panel) shadow-xl overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-(--portal-standard-border)">
          <div>
          <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
            Connector Details
          </DialogTitle>
          <DialogDescription>
            Review connector metadata and configuration details.
          </DialogDescription>
          </div>
          <button
            type="button"
            className="px-3 py-1 text-sm rounded border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30"
            onClick={() => setModal(CLOSED_MODAL_STATE)}
            aria-label="Close"
          >
            Close
          </button>
        </div>
        <div className="p-6 overflow-y-auto flex-1">
          {modal.loading ? (
            <div className="flex items-center justify-center py-12">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-(--portal-standard-info-text)"></div>
              <span className="ml-3 text-(--portal-standard-muted)">Loading connector details...</span>
            </div>
          ) : modal.error ? (
            <div className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-lg p-4">
              <div className="text-(--portal-standard-danger-text) font-medium mb-2">Error loading connector details</div>
              <div className="text-(--portal-standard-danger-text) text-sm">{modal.error}</div>
            </div>
          ) : modal.details ? (
            <div className="space-y-6">
              {/* Header with icon and name */}
              <div className="flex items-center gap-4 pb-4 border-b border-(--portal-standard-border)">
                {modal.details.properties?.iconUri && (
                  <img 
                    src={modal.details.properties.iconUri} 
                    alt="" 
                    className="w-16 h-16 rounded-lg border border-(--portal-standard-border)"
                  />
                )}
                <div className="flex-1">
                  <h4 className="text-2xl font-bold text-(--portal-standard-text)">
                    {modal.details.properties?.displayName || modal.details.name}
                  </h4>
                  {modal.details.properties?.publisher && (
                    <div className="text-sm text-(--portal-standard-muted) mt-1">
                      by {modal.details.properties.publisher}
                    </div>
                  )}
                </div>
                {modal.details.properties?.tier && (
                  <span className={`px-3 py-1 text-sm font-medium rounded-full ${
                    modal.details.properties.tier === 'Premium' 
                      ? 'bg-portal-accent-purple-bg text-portal-accent-purple-fg' 
                      : 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
                  }`}>
                    {modal.details.properties.tier}
                  </span>
                )}
              </div>

              {/* Description */}
              {modal.details.properties?.description && (
                <div>
                  <h5 className="text-sm font-semibold text-(--portal-standard-text) mb-2">Description</h5>
                  <p className="text-sm text-(--portal-standard-muted)">
                    {modal.details.properties.description}
                  </p>
                </div>
              )}

              {/* Key Properties */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {modal.details.properties?.apiVersion && (
                  <div className="bg-(--portal-standard-surface) rounded-lg p-3">
                    <div className="text-xs font-medium text-(--portal-standard-muted) mb-1">API Version</div>
                    <div className="text-sm text-(--portal-standard-text)">{modal.details.properties.apiVersion}</div>
                  </div>
                )}
                {modal.details.properties?.isCustomApi !== undefined && (
                  <div className="bg-(--portal-standard-surface) rounded-lg p-3">
                    <div className="text-xs font-medium text-(--portal-standard-muted) mb-1">Custom API</div>
                    <div className="text-sm text-(--portal-standard-text)">
                      {modal.details.properties.isCustomApi ? 'Yes' : 'No'}
                    </div>
                  </div>
                )}
                {modal.details.properties?.createdTime && (
                  <div className="bg-(--portal-standard-surface) rounded-lg p-3">
                    <div className="text-xs font-medium text-(--portal-standard-muted) mb-1">Created</div>
                    <div className="text-sm text-(--portal-standard-text)">
                      <DateTime value={modal.details.properties.createdTime} />
                    </div>
                  </div>
                )}
                {modal.details.properties?.changedTime && (
                  <div className="bg-(--portal-standard-surface) rounded-lg p-3">
                    <div className="text-xs font-medium text-(--portal-standard-muted) mb-1">Last Modified</div>
                    <div className="text-sm text-(--portal-standard-text)">
                      <DateTime value={modal.details.properties.changedTime} />
                    </div>
                  </div>
                )}
              </div>

              {/* Capabilities */}
              {modal.details.properties?.capabilities && modal.details.properties.capabilities.length > 0 && (
                <div>
                  <h5 className="text-sm font-semibold text-(--portal-standard-text) mb-2">Capabilities</h5>
                  <div className="flex flex-wrap gap-2">
                    {modal.details.properties.capabilities.map((cap, i) => (
                      <span key={i} className="px-2 py-1 text-xs font-medium bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) rounded">
                        {cap}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Metadata */}
              {modal.details.properties?.metadata && (
                <div>
                  <h5 className="text-sm font-semibold text-(--portal-standard-text) mb-2">Metadata</h5>
                  <div className="bg-(--portal-standard-surface) rounded-lg p-4 space-y-2 text-sm">
                    {modal.details.properties.metadata.brandColor && (
                      <div className="flex items-center gap-2">
                        <span className="text-(--portal-standard-muted)">Brand Color:</span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono">{modal.details.properties.metadata.brandColor}</span>
                          <div 
                            className="w-6 h-6 rounded border border-(--portal-standard-border)"
                            style={{ backgroundColor: modal.details.properties.metadata.brandColor }}
                          ></div>
                        </div>
                      </div>
                    )}
                    {modal.details.properties.metadata.source && (
                      <div>
                        <span className="text-(--portal-standard-muted)">Source:</span>{' '}
                        <span className="text-(--portal-standard-text)">{modal.details.properties.metadata.source}</span>
                      </div>
                    )}
                    {modal.details.properties.metadata.allowSharing !== undefined && (
                      <div>
                        <span className="text-(--portal-standard-muted)">Allow Sharing:</span>{' '}
                        <span className="text-(--portal-standard-text)">{modal.details.properties.metadata.allowSharing ? 'Yes' : 'No'}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Swagger Contact Information */}
              {modal.details.properties?.swagger?.info?.contact && (
                <div>
                  <h5 className="text-sm font-semibold text-(--portal-standard-text) mb-2">Contact Information</h5>
                  <div className="bg-(--portal-standard-surface) rounded-lg p-4 space-y-2 text-sm">
                    {modal.details.properties.swagger.info.contact.name && (
                      <div>
                        <span className="text-(--portal-standard-muted)">Name:</span>{' '}
                        <span className="text-(--portal-standard-text)">{modal.details.properties.swagger.info.contact.name}</span>
                      </div>
                    )}
                    {modal.details.properties.swagger.info.contact.email && (
                      <div>
                        <span className="text-(--portal-standard-muted)">Email:</span>{' '}
                        <a 
                          href={`mailto:${modal.details.properties.swagger.info.contact.email}`}
                          className="text-(--portal-standard-info-text) hover:underline"
                        >
                          {modal.details.properties.swagger.info.contact.email}
                        </a>
                      </div>
                    )}
                    {modal.details.properties.swagger.info.contact.url && (
                      <div>
                        <span className="text-(--portal-standard-muted)">URL:</span>{' '}
                        <a 
                          href={modal.details.properties.swagger.info.contact.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-(--portal-standard-info-text) hover:underline break-all"
                        >
                          {modal.details.properties.swagger.info.contact.url}
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Full JSON (collapsible) */}
              <details className="group">
                <summary className="cursor-pointer text-sm font-semibold text-(--portal-standard-text) hover:text-(--portal-standard-text)">
                  View Full JSON Response
                </summary>
                <pre className="mt-2 p-4 bg-gray-900 dark:bg-black text-gray-100 text-xs rounded-lg overflow-x-auto">
                  {JSON.stringify(modal.details, null, 2)}
                </pre>
              </details>
            </div>
          ) : (
            <div className="text-sm text-(--portal-standard-muted)">No details available.</div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
