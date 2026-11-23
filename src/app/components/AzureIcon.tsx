import Image from 'next/image'

interface AzureIconProps {
  className?: string
}

export default function AzureIcon({ className = "h-6 w-6" }: AzureIconProps) {
  // Extract dimensions from className if possible, default to 24x24
  const sizeMatch = className.match(/h-(\d+)/)
  const size = sizeMatch ? parseInt(sizeMatch[1]) * 4 : 24 // Convert Tailwind units to pixels (h-6 = 24px)
  
  return (
    <div className={className}>
      <Image 
        src="/azure-logo.svg" 
        alt="Azure" 
        width={size} 
        height={size}
        className="w-full h-full"
      />
    </div>
  )
}
