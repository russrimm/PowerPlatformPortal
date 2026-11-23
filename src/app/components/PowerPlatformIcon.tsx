import Image from 'next/image'

interface PowerPlatformIconProps {
  className?: string
}

export default function PowerPlatformIcon({ className = "h-6 w-6" }: PowerPlatformIconProps) {
  // Extract dimensions from className if possible, default to 24x24
  const sizeMatch = className.match(/h-(\d+)/)
  const size = sizeMatch ? parseInt(sizeMatch[1]) * 4 : 24 // Convert Tailwind units to pixels (h-6 = 24px)
  
  return (
    <div className={className}>
      <Image 
        src="/PowerPlatform_scalable.svg" 
        alt="Power Platform" 
        width={size} 
        height={size}
        className="w-full h-full"
      />
    </div>
  )
}
