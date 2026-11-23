'use client'
import { ArrowPathIcon, ExclamationTriangleIcon, HomeIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import React from 'react'
import ReportIssueButton from './ReportIssueButton'

interface PageErrorBoundaryProps {
  children: React.ReactNode
  pageName?: string
}

interface PageErrorBoundaryState {
  hasError: boolean
  error: Error | null
}

/**
 * Page-level error boundary for graceful error handling
 * Keeps navigation and layout intact when a page fails
 */
export class PageErrorBoundary extends React.Component<PageErrorBoundaryProps, PageErrorBoundaryState> {
  constructor(props: PageErrorBoundaryProps) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): PageErrorBoundaryState {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error(`Error in ${this.props.pageName || 'page'}:`, error, errorInfo)
    
    // In production, send to error reporting service
    if (process.env.NODE_ENV === 'production') {
      // Example: Send to Application Insights or similar
      // appInsights.trackException({ exception: error, properties: { page: this.props.pageName, ...errorInfo } })
    }
  }

  render() {
    if (this.state.hasError && this.state.error) {
      return (
        <div className="flex flex-col items-center justify-center min-h-[400px] p-8">
          <div className="max-w-md w-full bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800 p-6">
            <div className="flex items-center justify-center mb-4">
              <ExclamationTriangleIcon className="h-12 w-12 text-red-600 dark:text-red-400" />
            </div>
            
            <h2 className="text-xl font-semibold text-red-800 dark:text-red-200 text-center mb-2">
              {this.props.pageName ? `Error loading ${this.props.pageName}` : 'Page Error'}
            </h2>
            
            <p className="text-sm text-red-600 dark:text-red-400 text-center mb-4">
              {this.state.error.message || 'An unexpected error occurred on this page'}
            </p>
            
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <button
                onClick={() => this.setState({ hasError: false, error: null })}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors font-medium"
              >
                <ArrowPathIcon className="h-4 w-4" />
                Try Again
              </button>
              
              <Link
                href="/"
                className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded-lg transition-colors font-medium"
              >
                <HomeIcon className="h-4 w-4" />
                Go Home
              </Link>
            </div>

            <div className="flex justify-center mt-3">
              <ReportIssueButton
                error={this.state.error}
                boundary={this.props.pageName ?? 'PageErrorBoundary'}
              />
            </div>
            
            {process.env.NODE_ENV === 'development' && (
              <details className="mt-4 text-xs text-red-700 dark:text-red-300">
                <summary className="cursor-pointer font-medium mb-2">Error Details (Dev Only)</summary>
                <pre className="bg-red-100 dark:bg-red-950 p-2 rounded overflow-auto max-h-40">
                  {this.state.error.stack}
                </pre>
              </details>
            )}
          </div>
          
          <p className="text-sm text-gray-600 dark:text-gray-400 text-center mt-6 max-w-md">
            Don&apos;t worry - your navigation and other pages are still working. 
            The sidebar and other features remain available.
          </p>
        </div>
      )
    }

    return this.props.children
  }
}

export default PageErrorBoundary
