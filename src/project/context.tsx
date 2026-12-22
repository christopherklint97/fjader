// The open project as React context: ProjectScreen provides it, and every component inside the
// screen reads it with useProject().
import { createContext, useContext } from 'react'
import type { Project } from './types'

export const ProjectContext = createContext<Project | null>(null)

export function useProject(): Project {
	const project = useContext(ProjectContext)
	if (!project) throw new Error('useProject() is called outside ProjectScreen')
	return project
}
