import React from 'react'

interface ComputerDesktopCustomIconProps extends React.SVGProps<SVGSVGElement> {
  className?: string
}

export default function ComputerDesktopCustomIcon({ className = "h-6 w-6", ...props }: ComputerDesktopCustomIconProps) {
  return (
    <svg 
      xmlns="http://www.w3.org/2000/svg" 
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...props}
    >
      {/* Monitor screen */}
      <rect x="2" y="3" width="20" height="14" rx="2" />
      
      {/* Monitor stand */}
      <path d="M8 21h8" />
      <path d="M12 17v4" />
    </svg>
  )
}
