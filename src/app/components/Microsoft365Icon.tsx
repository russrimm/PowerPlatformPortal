import Image from 'next/image'

interface Microsoft365IconProps {
  className?: string
}

export default function Microsoft365Icon({ className = "h-6 w-6" }: Microsoft365IconProps) {
  // Extract dimensions from className if possible, default to 24x24
  const sizeMatch = className.match(/h-(\d+)/)
  const size = sizeMatch ? parseInt(sizeMatch[1]) * 4 : 24 // Convert Tailwind units to pixels (h-6 = 24px)
  
  return (
    <div className={className}>
      <Image 
        src="/m365.svg" 
        alt="Microsoft 365" 
        width={size} 
        height={size}
        className="w-full h-full"
      />
    </div>
  )
}
