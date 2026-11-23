import ThreatProtectionClient from './ThreatProtectionClient'

export const metadata = {
  title: 'Copilot Studio Threat Protection | Portal 360°',
  description:
    'Enable Microsoft Defender real-time protection for Copilot Studio agents across many Power Platform environments.',
}

export default function ThreatProtectionPage() {
  return <ThreatProtectionClient />
}
