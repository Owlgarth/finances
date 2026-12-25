import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useWorkspace } from '../../contexts/WorkspaceContext'

interface Labels {
  message: string
  retry: string
}

interface SlotProps {
  labels: Labels
  children: ReactNode
}

interface SlotState {
  error: Error | null
}

/* Render errors can only be caught by a class component (React has no hook
   equivalent for getDerivedStateFromError). The copy resolves in the wrapper
   below, since hooks cannot live in a class, and the wrapper keys this slot
   on the workspace id: a switch re-mounts the widget and clears an error
   frozen in from the previous workspace. */
class WidgetErrorSlot extends Component<SlotProps, SlotState> {
  state: SlotState = { error: null }

  static getDerivedStateFromError(error: Error): SlotState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // A caught render error is invisible otherwise; keep a trace for debugging.
    console.error('Home widget render failed', error, info)
  }

  render() {
    if (this.state.error != null) {
      return (
        <div className="border border-border rounded-sm bg-surface p-4 text-sm space-y-2">
          <p className="text-text-muted">{this.props.labels.message}</p>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="text-primary hover:text-primary-hover touch-hit"
          >
            {this.props.labels.retry}
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

export default function WidgetErrorBoundary({ children }: { children: ReactNode }) {
  const { t } = useTranslation('dashboard')
  const { workspace } = useWorkspace()
  const labels: Labels = { message: t('widgetError.message'), retry: t('widgetError.retry') }
  return (
    <WidgetErrorSlot key={workspace?.id ?? 'no-workspace'} labels={labels}>
      {children}
    </WidgetErrorSlot>
  )
}
