// The shapes the import passes between its steps (docs/specs/15-import.md, "Contracts provided").

export interface ImportRun {
	text: string
	em?: boolean
	strong?: boolean
	underline?: boolean
	strike?: boolean
}

export interface ImportBlock {
	/** `scenebreak` is never read from a file: split() produces it for a scene-break line that is
	 * kept (sceneBreaks: 'keep'). */
	kind: 'paragraph' | 'heading' | 'blockquote' | 'pagebreak' | 'scenebreak'
	level?: 1 | 2 | 3 | 4 | 5 | 6
	centred?: boolean
	runs: ImportRun[]
}

/** What the import left out. `count` is how many of it there were. */
export interface ImportWarning {
	kind: 'images' | 'tables' | 'lists' | 'footnotes' | 'comments' | 'trackedChanges'
	count: number
}

export type ImportErrorCode = 'tooLarge' | 'unsupported' | 'notDocx' | 'unreadable' | 'bomb'

/** A file the import refuses; the code says why. */
export class ImportError extends Error {
	readonly code: ImportErrorCode
	constructor(code: ImportErrorCode, message: string = code) {
		super(message)
		this.name = 'ImportError'
		this.code = code
	}
}

/** The text of a block. */
export function blockText(block: ImportBlock): string {
	let text = ''
	for (const run of block.runs) text += run.text
	return text
}
