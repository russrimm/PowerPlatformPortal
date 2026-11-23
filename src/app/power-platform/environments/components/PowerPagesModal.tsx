'use client'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import DateTime from '@/app/components/DateTime'

interface PowerPagesSite {
  id?: string
  name: string
  websiteUrl?: string
  subdomain?: string
  type?: string
  siteVisibility?: string
  status?: string
  selectedBaseLanguage?: string
  packageVersion?: string
  createdOn?: string
  templateName?: string
  customHostNames?: string[]
}

interface PowerPagesModalState {
  open: boolean
  items: PowerPagesSite[]
  title: string
  loading?: boolean
  error?: string | null
  environmentId?: string | null
}

interface PowerPagesModalProps {
  modal: PowerPagesModalState
  setModal: (state: PowerPagesModalState | ((prev: PowerPagesModalState) => PowerPagesModalState)) => void
  searchText: string
  setSearchText: (text: string) => void
}

export default function PowerPagesModal({
  modal,
  setModal,
  searchText,
  setSearchText
}: PowerPagesModalProps) {
  if (!modal.open) return null

  return (
    <Dialog open={modal.open} onOpenChange={(open) => { if (!open) setModal({ open: false, items: [], title: '', loading: false, error: null, environmentId: null }) }}>
      <DialogContent
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="w-full max-w-6xl md:max-w-7xl rounded-lg bg-(--portal-standard-panel) shadow-xl"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-(--portal-standard-border)">
          <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
            {modal.title}
          </DialogTitle>
          <button
            type="button"
            className="px-2 py-1 text-sm rounded border"
            onClick={() => setModal({ open: false, items: [], title: '', loading: false, error: null, environmentId: null })}
            aria-label="Close"
          >
            Close
          </button>
        </div>
        <div className="flex flex-col max-h-[75vh]">
          {modal.loading ? (
            <div className="flex items-center gap-3 p-4">
              <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-(--portal-standard-warning-text)"></div>
              <span className="text-(--portal-standard-muted)">Loading Power Pages sites...</span>
            </div>
          ) : modal.error ? (
            <div className="text-sm text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3 m-4">
              <div className="font-medium mb-1">Error loading Power Pages sites</div>
              <div className="mb-1">{modal.error}</div>
              <div className="text-xs opacity-80">Tip: Ensure you have permission to view Power Pages in this environment.</div>
            </div>
          ) : modal.items.length === 0 ? (
            <div className="text-sm text-(--portal-standard-muted) p-4">No Power Pages sites found in this environment.</div>
          ) : (
            <>
              <div className="sticky top-0 z-10 bg-(--portal-standard-panel) px-4 pt-4 pb-3 border-b border-(--portal-standard-border)">
                <input
                  aria-label="Search Power Pages sites"
                  type="text"
                  placeholder="Search Power Pages sites..."
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  className="w-full px-3 py-2 border border-(--portal-standard-border) rounded-md bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                />
              </div>
              <div className="overflow-y-auto flex-1 p-4">
                <div className="space-y-3">
                  {modal.items
                    .filter(site => {
                      if (!searchText) return true
                      const search = searchText.toLowerCase()
                      return (
                        (site.name || '').toLowerCase().includes(search) ||
                        (site.websiteUrl || '').toLowerCase().includes(search) ||
                        (site.subdomain || '').toLowerCase().includes(search)
                      )
                    })
                    .map((site, idx) => (
                      <div key={site.id || idx} className="p-4 border border-(--portal-standard-border) rounded-lg bg-(--portal-standard-surface)">
                        <div className="flex items-start justify-between gap-4">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-2">
                              <h4 className="text-base font-semibold text-(--portal-standard-text) truncate">
                                {site.name}
                              </h4>
                              {site.type && (
                                <span className={`px-2 py-0.5 text-xs font-medium rounded ${
                                  site.type === 'Production' 
                                    ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
                                    : 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
                                }`}>
                                  {site.type}
                                </span>
                              )}
                              {site.siteVisibility && (
                                <span className={`px-2 py-0.5 text-xs font-medium rounded ${
                                  site.siteVisibility === 'public' 
                                    ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
                                    : 'bg-(--portal-standard-surface) text-(--portal-standard-text)'
                                }`}>
                                  {site.siteVisibility}
                                </span>
                              )}
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1 text-sm text-(--portal-standard-muted)">
                              {site.websiteUrl && (
                                <div className="flex items-center gap-1">
                                  <span className="font-medium">URL:</span>
                                  <a href={site.websiteUrl} target="_blank" rel="noopener noreferrer" className="text-(--portal-standard-info-text) hover:underline truncate">
                                    {site.websiteUrl}
                                  </a>
                                </div>
                              )}
                              {site.subdomain && (
                                <div>
                                  <span className="font-medium">Subdomain:</span> {site.subdomain}
                                </div>
                              )}
                              {site.status && (
                                <div>
                                  <span className="font-medium">Status:</span> {site.status}
                                </div>
                              )}
                              {site.selectedBaseLanguage && (
                                <div>
                                  <span className="font-medium">Language ID:</span> {site.selectedBaseLanguage}
                                </div>
                              )}
                              {site.packageVersion && (
                                <div>
                                  <span className="font-medium">Package Version:</span> {site.packageVersion}
                                </div>
                              )}
                              {site.createdOn && (
                                <div>
                                  <span className="font-medium">Created:</span> <DateTime value={site.createdOn} mode="date" />
                                </div>
                              )}
                              {site.templateName && (
                                <div className="col-span-2">
                                  <span className="font-medium">Template:</span> {site.templateName}
                                </div>
                              )}
                              {site.customHostNames && site.customHostNames.length > 0 && (
                                <div className="col-span-2">
                                  <span className="font-medium">Custom Hostnames:</span> {site.customHostNames.join(', ')}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
