// The editor panes, in the main region (docs/specs/05-editor-windowing.md). One pane fills the
// region; package 16 adds the split view. Other features reach the pane with useActivePane().
import { createContext, type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react'
import { useProject } from '../project'
import { createEditorPane } from './pane'
import type { EditorPane } from './types'

const ActivePane = createContext<EditorPane | null>(null)
const SetActivePane = createContext<((pane: EditorPane | null) => void) | null>(null)

/** Holds the active pane for everything on the project screen (toolbar, find, panels). */
export function ActivePaneProvider({ children }: { children: ReactNode }) {
	const [pane, setPane] = useState<EditorPane | null>(null)
	return (
		<SetActivePane.Provider value={setPane}>
			<ActivePane.Provider value={pane}>{children}</ActivePane.Provider>
		</SetActivePane.Provider>
	)
}

/** The pane with the writer's attention, or null before it exists. */
export function useActivePane(): EditorPane | null {
	return useContext(ActivePane)
}

export function EditorPanes() {
	const project = useProject()
	const setActive = useContext(SetActivePane)
	const host = useRef<HTMLDivElement>(null)

	useLayoutEffect(() => {
		const element = host.current
		if (!element) return
		const pane = createEditorPane(element, {
			paneId: 'main',
			profile: project.profile,
			project: project.store,
			scenes: project.scenes,
			undo: project.undo,
			navigator: project.navigator,
			storage: project.storage,
		})
		setActive?.(pane)
		return () => {
			setActive?.(null)
			pane.destroy()
		}
	}, [project, setActive])

	return <div ref={host} className="fj-panes" />
}
