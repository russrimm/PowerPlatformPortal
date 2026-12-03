import React from 'react'

interface PowerPlatformIconProps extends React.SVGProps<SVGSVGElement> {
  className?: string
}

// A neutral four-tile glyph that stands in for the Power Platform area. It is drawn here, not a
// vendor logo, and it takes its size and color from the caller like the other nav icons.
export default function PowerPlatformIcon({ className = "h-6 w-6", ...props }: PowerPlatformIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      className={className}
      {...props}
    >
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="2" opacity="0.6" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="2" opacity="0.6" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
    </svg>
  )
}
