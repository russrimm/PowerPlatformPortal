/**
 * Shared types and utilities for service health
 * Safe for both client and server components
 */

export interface ServiceHealthIssue {
  id: string;
  title?: string;
  status?: string;
  startDateTime?: string;
  endDateTime?: string;
  lastModifiedDateTime?: string;
  classification?: string;
  origin?: string;
  service?: string;
  feature?: string;
  featureGroup?: string;
  impactDescription?: string;
  isResolved?: boolean;
  details?: Array<{
    published?: string;
    content?: string;
  }>;
  posts?: Array<{
    createdDateTime?: string;
    postType?: string;
    description?: {
      content?: string;
    };
  }>;
}

export interface ServiceHealthRow {
  id: string;
  service?: string;
  status?: string;
  lastUpdatedDateTime?: string;
  issues?: ServiceHealthIssue[];
  [key: string]: unknown;
}

/**
 * Maps service status to a standardized health status based on issues
 * - Red (degraded): Has at least one current (unresolved) issue
 * - Green (healthy): Has no current issues
 */
export function getHealthStatus(service: ServiceHealthRow): 'healthy' | 'warning' | 'degraded' | 'unknown' {
  const issues = service.issues || [];
  
  // Filter out resolved issues
  const unresolvedIssues = issues.filter(issue => !issue.isResolved);
  
  // If any current issues exist, show RED
  if (unresolvedIssues.length > 0) {
    return 'degraded';
  }
  
  // No current issues = GREEN (healthy)
  return 'healthy';
}

/**
 * Gets the display color for a health status
 */
export function getHealthColor(status: 'healthy' | 'warning' | 'degraded' | 'unknown'): {
  dot: string;
  bg: string;
  text: string;
  border: string;
} {
  switch (status) {
    case 'healthy':
      return {
        dot: 'bg-emerald-500',
        bg: 'bg-emerald-500/10',
        text: 'text-emerald-400',
        border: 'border-emerald-500/20',
      };
    case 'warning':
      return {
        dot: 'bg-amber-500',
        bg: 'bg-amber-500/10',
        text: 'text-amber-400',
        border: 'border-amber-500/20',
      };
    case 'degraded':
      return {
        dot: 'bg-red-500',
        bg: 'bg-red-500/10',
        text: 'text-red-400',
        border: 'border-red-500/20',
      };
    case 'unknown':
    default:
      return {
        dot: 'bg-slate-500',
        bg: 'bg-slate-500/10',
        text: 'text-slate-400',
        border: 'border-slate-500/20',
      };
  }
}

/**
 * Gets a short display label for a service name
 */
export function getServiceLabel(service?: string): string {
  if (!service) return 'Unknown';
  
  const labelMap: Record<string, string> = {
    'Microsoft 365 suite': 'M365',
    'Exchange Online': 'Exchange',
    'SharePoint Online': 'SharePoint',
    'Microsoft Teams': 'Teams',
    'OneDrive for Business': 'OneDrive',
    'Skype for Business': 'Skype',
    'Azure Information Protection': 'AIP',
    'Microsoft Intune': 'Intune',
    'Identity Service': 'Identity',
    'Azure Active Directory': 'Entra ID',
    'Microsoft Defender': 'Defender',
    'Power Platform': 'Power Platform',
    'Dynamics 365': 'Dynamics',
  };
  
  return labelMap[service] || service;
}
