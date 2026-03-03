import React, { Component, ReactNode } from 'react'

interface Props {
  children: ReactNode
  fallback?: ReactNode
  componentName?: string
}

interface State {
  hasError: boolean
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error(`[ErrorBoundary ${this.props.componentName || 'Component'}] Caught error:`, error)
    console.error('Error info:', errorInfo)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="p-4 border border-red-500/20 rounded-lg bg-red-500/5">
          <p className="text-red-500 text-sm">
            {this.props.fallback || `Something went wrong in ${this.props.componentName || 'this component'}. Check console for details.`}
          </p>
          {this.state.error && (
            <details className="mt-2 text-xs text-neutral-500">
              <summary className="cursor-pointer">Error details</summary>
              <pre className="mt-2 overflow-auto">{this.state.error.toString()}</pre>
            </details>
          )}
        </div>
      )
    }

    return this.props.children
  }
}
