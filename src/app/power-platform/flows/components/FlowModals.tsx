'use client'

import dynamic from 'next/dynamic'
import type { DesktopFlowListItem } from './DesktopFlowDetailsModal'
import type { Flow } from '../types'
import { getFlowDisplayName, getFlowGuid } from '../flowDefinition'

const FlowRunHistoryModal = dynamic(() => import('./FlowRunHistoryModal'), { ssr: false })
const DesktopFlowDetailsModal = dynamic(() => import('./DesktopFlowDetailsModal'), { ssr: false })
const CreateCloudFlowModal = dynamic(() => import('./CreateCloudFlowModal'), { ssr: false })
const FlowAiChatPanel = dynamic(() => import('./FlowAiChatPanel'), { ssr: false })
const ShareFlowModal = dynamic(() => import('./ShareFlowModal'), { ssr: false })
const DeleteFlowModal = dynamic(() => import('./DeleteFlowModal'), { ssr: false })

interface FlowModalsProps {
  environmentId: string
  deleteFlowTarget: Flow | null
  setDeleteFlowTarget: (flow: Flow | null) => void
  selectedFlow: Flow | null
  setSelectedFlow: (flow: Flow | null) => void
  shareFlowTarget: Flow | null
  setShareFlowTarget: (flow: Flow | null) => void
  flowAiChatContext: Record<string, unknown> | null
  showFlowAiChat: boolean
  setShowFlowAiChat: (show: boolean) => void
  setFlowAiChatContext: (context: Record<string, unknown> | null) => void
  showCreateCloudFlow: boolean
  setShowCreateCloudFlow: (show: boolean) => void
  flowView: 'cloud' | 'desktop'
  mutateFlows: () => void
  showFlowLogs: boolean
  selectedFlowForLogs: Flow | null
  setShowFlowLogs: (show: boolean) => void
  setSelectedFlowForLogs: (flow: Flow | null) => void
  showDesktopFlowDetail: boolean
  selectedDesktopFlow: DesktopFlowListItem | null
  setShowDesktopFlowDetail: (show: boolean) => void
  setSelectedDesktopFlow: (flow: DesktopFlowListItem | null) => void
}

export default function FlowModals(props: FlowModalsProps) {
  const shareRecord = props.shareFlowTarget as (Flow & { id?: string; displayName?: string }) | null
  return (
    <>
      <DeleteFlowModal isOpen={!!props.deleteFlowTarget} onClose={() => props.setDeleteFlowTarget(null)} environmentId={props.environmentId} flowId={getFlowGuid(props.deleteFlowTarget)} flowName={getFlowDisplayName(props.deleteFlowTarget)} onDeleted={() => { props.setDeleteFlowTarget(null); props.setSelectedFlow(null); props.mutateFlows() }} />
      <ShareFlowModal isOpen={!!props.shareFlowTarget} onClose={() => props.setShareFlowTarget(null)} environmentId={props.environmentId} flowId={shareRecord?.name || shareRecord?.workflowId || shareRecord?.id || ''} flowName={shareRecord?.properties?.displayName || shareRecord?.displayName} />
      <FlowAiChatPanel flow={props.flowAiChatContext} isOpen={props.showFlowAiChat} onClose={() => { props.setShowFlowAiChat(false); props.setFlowAiChatContext(null) }} />
      <CreateCloudFlowModal open={props.showCreateCloudFlow} environmentId={props.environmentId || null} onClose={() => props.setShowCreateCloudFlow(false)} onCreated={() => { if (props.flowView === 'cloud') props.mutateFlows() }} />
      {props.showFlowLogs && props.selectedFlowForLogs && <FlowRunHistoryModal environmentId={props.environmentId} workflowId={props.selectedFlowForLogs.workflowId || String(props.selectedFlowForLogs.workflowid ?? '')} flowName={props.selectedFlowForLogs.name} onClose={() => { props.setShowFlowLogs(false); props.setSelectedFlowForLogs(null) }} />}
      {props.showDesktopFlowDetail && props.selectedDesktopFlow && <DesktopFlowDetailsModal flow={props.selectedDesktopFlow} environmentId={props.environmentId} isOpen={props.showDesktopFlowDetail} onClose={() => { props.setShowDesktopFlowDetail(false); props.setSelectedDesktopFlow(null) }} />}
    </>
  )
}
