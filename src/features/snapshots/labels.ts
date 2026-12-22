import { t } from '../../i18n'
import type { SnapshotMeta } from '../../storage/protocol'

/** What a snapshot is called: its name, or its kind. */
export function kindLabel(s: Pick<SnapshotMeta, 'name' | 'kind'>): string {
	return s.name ?? t(`snapshots.kind.${s.kind}`)
}

export function wordsLabel(count: number): string {
	return count === 1 ? t('snapshots.words.one') : t('snapshots.words.other', { count })
}

export function whenLabel(ms: number): string {
	return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
