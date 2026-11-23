import React from 'react'

interface FolderStackIconProps extends React.SVGProps<SVGSVGElement> {
  className?: string
}

export default function FolderStackIcon({ className = "h-6 w-6", ...props }: FolderStackIconProps) {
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
      {/* Back folder */}
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
      
      {/* Front folder overlay */}
      <path d="M2 10h20" opacity="0.5" />
    </svg>
  )
}
