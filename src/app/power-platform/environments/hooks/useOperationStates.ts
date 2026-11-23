/**
 * Custom hook for managing operation states (loading, errors, success) for environment operations
 */

import { useState } from 'react'

export interface OperationState {
  loading: boolean
  error: string | null
}

export interface BackupOperationState extends OperationState {
  success: string | null
}

export interface BackupsListState extends OperationState {
  backups: any[]
}

export function useOperationStates() {
  // Managed environment state
  const [managedEnvOps, setManagedEnvOps] = useState<Record<string, OperationState>>({})
  
  // Environment state operations (enable/disable)
  const [envStateOps, setEnvStateOps] = useState<Record<string, OperationState>>({})
  
  // Delete environment state
  const [deleteEnvOps, setDeleteEnvOps] = useState<Record<string, OperationState>>({})
  
  // Backup environment state
  const [backupOps, setBackupOps] = useState<Record<string, BackupOperationState>>({})
  const [backupsList, setBackupsList] = useState<Record<string, BackupsListState>>({})
  const [showBackups, setShowBackups] = useState<Record<string, boolean>>({})
  
  // Force failover state
  const [failoverOps, setFailoverOps] = useState<Record<string, BackupOperationState>>({})

  // Restore environment state
  const [restoreOps, setRestoreOps] = useState<Record<string, BackupOperationState>>({})

  // Copy environment state
  const [copyOps, setCopyOps] = useState<Record<string, BackupOperationState>>({})

  // Reset environment state
  const [resetOps, setResetOps] = useState<Record<string, BackupOperationState>>({})

  return {
    managedEnvOps,
    setManagedEnvOps,
    envStateOps,
    setEnvStateOps,
    deleteEnvOps,
    setDeleteEnvOps,
    backupOps,
    setBackupOps,
    backupsList,
    setBackupsList,
    showBackups,
    setShowBackups,
    failoverOps,
    setFailoverOps,
    restoreOps,
    setRestoreOps,
    copyOps,
    setCopyOps,
    resetOps,
    setResetOps
  }
}
