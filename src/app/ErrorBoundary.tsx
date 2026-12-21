// Catches an exception in the interface and shows what happened with a way out. It does not stop
// the storage worker (architecture.md section 12).
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { t } from '../i18n'
import { reloadApp } from '../platform/lifecycle'

interface Props {
	children: ReactNode
}

interface State {
	error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
	override state: State = { error: null }

	static getDerivedStateFromError(error: unknown): State {
		return { error: error instanceof Error ? error : new Error(String(error)) }
	}

	override componentDidCatch(error: unknown, info: ErrorInfo): void {
		console.error(error, info.componentStack)
	}

	override render(): ReactNode {
		const { error } = this.state
		if (!error) return this.props.children
		return (
			<div className="fj-error" role="alert">
				<h1>{t('app.error.title')}</h1>
				<p>{t('app.error.body')}</p>
				<pre className="fj-error__detail">{error.message}</pre>
				<button
					type="button"
					className="fj-button fj-button--primary"
					onClick={() => void reloadApp()}
				>
					{t('app.error.reload')}
				</button>
			</div>
		)
	}
}
