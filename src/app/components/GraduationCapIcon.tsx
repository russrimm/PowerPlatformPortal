import React from 'react'

interface GraduationCapIconProps extends React.SVGProps<SVGSVGElement> {
  className?: string
}

export default function GraduationCapIcon({ className = "h-6 w-6", ...props }: GraduationCapIconProps) {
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
      {/* Graduation cap top */}
      <path d="M22 10l-10-5-10 5 10 5 10-5z" />
      
      {/* Tassel */}
      <path d="M6 12v5c0 2.21 2.69 4 6 4s6-1.79 6-4v-5" />
      
      {/* Cap string */}
      <path d="M12 15v6" />
    </svg>
  )
}
