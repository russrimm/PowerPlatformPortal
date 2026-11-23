'use client'

export const TENANT_SWITCH_STARTED = 'portal360:tenant-switch-started'

let tenantSwitchPending = false

/** New scoped surfaces must not render old actions if mounted during a switch. */
export function isTenantSwitchPending() {
  return tenantSwitchPending
}

/** Notify scoped work synchronously, before a request can change the tenant cookie. */
export function announceTenantSwitchStarted() {
  tenantSwitchPending = true
  window.dispatchEvent(new Event(TENANT_SWITCH_STARTED))
}

export const TENANT_SWITCH_COMPLETED = 'portal360:tenant-switch-completed'

/** Notify tenant-context displays (header chip, page scope lines) to reload. */
export function announceTenantSwitchCompleted() {
  tenantSwitchPending = false
  window.dispatchEvent(new Event(TENANT_SWITCH_COMPLETED))
}

export const OPEN_TENANT_SWITCHER = 'portal360:open-tenant-switcher'

/** Ask the navigation's tenant switcher to open and take focus (header chip entry point). */
export function requestTenantSwitcher() {
  window.dispatchEvent(new Event(OPEN_TENANT_SWITCHER))
}
