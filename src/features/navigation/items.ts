// What quick open can go to. Each kind of thing is a source that lists its items; scenes and
// folders are the only source today, and the story bible adds characters and locations by adding
// a source to SOURCES (docs/specs/10-navigation.md).
import { t } from '../../i18n'
import type { Position } from '../../model/types'
import type { Project } from '../../project'
import { rank } from './rank'

export interface QuickOpenItem {
	/** Unique across sources (a node id, or a prefixed id for other kinds). */
	id: string
	kind: string
	/** What the writer types against and sees. */
	title: string
	/** Where it lives, for example the folders above a scene. Empty at the top level. */
	path: string
	/** Extra words after the path (the position of an untitled scene), or null. */
	detail: string | null
	/** Where choosing it goes. */
	target: Position
}

export interface QuickOpenSource {
	kind: string
	/** The items in the order ties are broken (manuscript order for scenes). */
	items(project: Project): QuickOpenItem[]
}

/** Scenes and folders. A folder goes to its first scene; one without scenes is not listed. */
export const nodeSource: QuickOpenSource = {
	kind: 'node',
	items({ store }) {
		const items: QuickOpenItem[] = []
		let sceneNumber = 0
		const walk = (parentId: string | null, path: string[]): string | null => {
			let first: string | null = null
			for (const row of store.children(parentId)) {
				if (row.kind === 'scene') {
					sceneNumber++
					first ??= row.id
					items.push({
						id: row.id,
						kind: 'scene',
						title: row.title || t('editor.untitledScene'),
						path: path.join(' / '),
						detail: row.title ? null : t('quickOpen.sceneNumber', { n: sceneNumber }),
						target: { sceneId: row.id, offset: 0 },
					})
					continue
				}
				const title = row.title || t('editor.untitledFolder')
				const at = items.length
				// Reserve the folder's place before its children, then fill in where it goes.
				items.push({
					id: row.id,
					kind: 'folder',
					title,
					path: path.join(' / '),
					detail: t('quickOpen.folder'),
					target: { sceneId: '', offset: 0 },
				})
				const inside = walk(row.id, [...path, title])
				if (inside === null) items.splice(at, 1)
				else (items[at] as QuickOpenItem).target.sceneId = inside
				first ??= inside
			}
			return first
		}
		walk(null, [])
		return items
	},
}

export const SOURCES: readonly QuickOpenSource[] = [nodeSource]

export function collectItems(
	project: Project,
	sources: readonly QuickOpenSource[] = SOURCES,
): QuickOpenItem[] {
	return sources.flatMap((source) => source.items(project))
}

export const RECENT_SHOWN = 10
export const RESULTS_SHOWN = 50

/** The items quick open lists for a query: the recent scenes when it is empty, else the ranked
 * matches (capped, to keep the list light on a large manuscript). */
export function resultsFor(
	query: string,
	items: readonly QuickOpenItem[],
	byId: ReadonlyMap<string, QuickOpenItem>,
	recent: readonly string[],
): QuickOpenItem[] {
	const text = query.trim()
	const found =
		text === ''
			? recent.filter((id) => byId.has(id)).slice(0, RECENT_SHOWN)
			: rank(text, items as QuickOpenItem[]).slice(0, RESULTS_SHOWN)
	return found.flatMap((id) => byId.get(id) ?? [])
}
