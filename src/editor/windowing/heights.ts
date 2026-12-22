// Slot heights (architecture.md section 8.1): measured heights are remembered for the session;
// a scene never measured gets the profile's estimate. Both are discarded when the width changes.
import type { FormatProfile, PaneLayout } from '../../model/profile'
import type { SceneId, SceneStats } from '../../model/types'

const SAMPLE =
	'It was late in the afternoon when the letter came, and she read it twice before she put it down.'

/** Measures the pane's text metrics with a hidden scene laid out like a real one. column is the
 * element the slots live in. */
export function measureLayout(column: HTMLElement): PaneLayout {
	const doc = column.ownerDocument
	const slot = doc.createElement('div')
	slot.className = 'slot probe'
	slot.setAttribute('aria-hidden', 'true')
	const editor = doc.createElement('div')
	editor.className = 'ProseMirror scene-text'
	const first = doc.createElement('p')
	const span = doc.createElement('span')
	span.textContent = SAMPLE
	first.append(span)
	const second = doc.createElement('p')
	second.textContent = 'x'
	editor.append(first, second)
	slot.append(editor)
	column.append(slot)
	try {
		const style = getComputedStyle(first)
		const slotStyle = getComputedStyle(slot)
		const fontSize = Number.parseFloat(style.fontSize) || 16
		const lineHeight = Number.parseFloat(style.lineHeight) || fontSize * 1.6
		const blockGap = Math.max(0, second.offsetTop - first.offsetTop - first.offsetHeight)
		const padding =
			(Number.parseFloat(slotStyle.paddingTop) || 0) +
			(Number.parseFloat(slotStyle.paddingBottom) || 0)
		const charWidth = span.getBoundingClientRect().width / SAMPLE.length || fontSize * 0.5
		return {
			contentWidth: first.clientWidth || 600,
			charWidth,
			lineHeight,
			blockGap,
			scenePadding: padding / 2,
		}
	} finally {
		slot.remove()
	}
}

export class Heights {
	private remembered = new Map<SceneId, number>()

	constructor(
		private profile: FormatProfile,
		private stats: (id: SceneId) => SceneStats,
		public layout: PaneLayout,
	) {}

	/** The remembered height, or the estimate. */
	of(id: SceneId): number {
		return (
			this.remembered.get(id) ??
			Math.round(this.profile.estimateHeight(this.stats(id), this.layout))
		)
	}

	remember(id: SceneId, height: number): void {
		if (height > 0) this.remembered.set(id, height)
	}

	forget(id: SceneId): void {
		this.remembered.delete(id)
	}

	/** After a width change: every measured height is stale. */
	reset(layout: PaneLayout): void {
		this.layout = layout
		this.remembered.clear()
	}
}
