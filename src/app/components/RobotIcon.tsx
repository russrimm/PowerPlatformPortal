import React from 'react'

interface RobotIconProps extends React.SVGProps<SVGSVGElement> {
  className?: string
}

export default function RobotIcon({ className = "h-6 w-6", ...props }: RobotIconProps) {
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
      {/* Antenna */}
      <path d="M12 3.5v2" />
      <circle cx="12" cy="2.5" r="1.25" fill="currentColor" stroke="none" />

      {/* Head */}
      <rect x="3.5" y="5.5" width="17" height="13" rx="3.5" />

      {/* Eyes */}
      <path d="M8.75 10.5v2" />
      <path d="M15.25 10.5v2" />

      {/* Mouth */}
      <path d="M9.5 15.5h5" />

      {/* Side sensors */}
      <path d="M1.5 10.5v3" />
      <path d="M22.5 10.5v3" />

      {/* Feet */}
      <path d="M8 18.5v3" opacity="0.5" />
      <path d="M16 18.5v3" opacity="0.5" />
    </svg>
  )
}
