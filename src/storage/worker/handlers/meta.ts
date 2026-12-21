// Project settings: the meta table (architecture.md section 5) as ProjectMeta.
import type { ManuscriptInfo, ProjectMeta } from '../../../model/types'
import type { Ctx } from '../context'
import type { Db, SqlValue } from '../db'
import { failure } from '../errors'

export const FORMAT = 'fjader-project'

export const DEFAULT_MANUSCRIPT: ManuscriptInfo = {
	byline: '',
	contact: '',
	surname: '',
	titleKeyword: '',
	font: 'modern',
	endMark: true,
}

type Key = keyof ProjectMeta

const COLUMNS: Record<Key, string> = {
	projectId: 'project_id',
	title: 'title',
	profile: 'profile',
	lang: 'lang',
	createdAt: 'created_at',
	lastPosition: 'last_position',
	lastBackupAt: 'last_backup_at',
	changedSinceBackup: 'changed_since_backup',
	targetWords: 'target_words',
	targetDaily: 'target_daily',
	manuscript: 'manuscript',
}

const FIXED: readonly Key[] = ['projectId', 'profile', 'createdAt']

function encode(key: Key, value: unknown): SqlValue {
	switch (key) {
		case 'lastPosition':
		case 'manuscript':
			return value === null || value === undefined ? null : JSON.stringify(value)
		case 'changedSinceBackup':
			return value ? 1 : 0
		case 'createdAt':
		case 'lastBackupAt':
		case 'targetWords':
		case 'targetDaily':
			return value === null || value === undefined ? null : Number(value)
		default:
			return String(value)
	}
}

function json<T>(value: SqlValue | undefined, fallback: T): T {
	if (typeof value !== 'string') return fallback
	try {
		return JSON.parse(value) as T
	} catch {
		return fallback
	}
}

function numberOrNull(value: SqlValue | undefined): number | null {
	return value === null || value === undefined ? null : Number(value)
}

/** Reads the meta table. Throws `corrupt` when the table is missing. */
export async function readMeta(db: Db): Promise<ProjectMeta> {
	let rows: SqlValue[][]
	try {
		rows = await db.all('SELECT key, value FROM meta')
	} catch (error) {
		throw failure('corrupt', `no project metadata: ${String(error)}`)
	}
	const map = new Map(rows.map((row) => [String(row[0]), row[1] ?? null]))
	return {
		projectId: String(map.get('project_id') ?? ''),
		title: String(map.get('title') ?? ''),
		profile: 'prose',
		lang: String(map.get('lang') ?? 'en'),
		createdAt: Number(map.get('created_at') ?? 0),
		lastPosition: json(map.get('last_position'), null),
		lastBackupAt: numberOrNull(map.get('last_backup_at')),
		changedSinceBackup: Number(map.get('changed_since_backup') ?? 0) === 1,
		targetWords: numberOrNull(map.get('target_words')),
		targetDaily: numberOrNull(map.get('target_daily')),
		manuscript: { ...DEFAULT_MANUSCRIPT, ...json(map.get('manuscript'), {}) },
	}
}

/** Writes the given fields, with no checks and no change marking. */
export async function writeMeta(db: Db, patch: Partial<ProjectMeta>): Promise<void> {
	for (const [key, value] of Object.entries(patch) as [Key, unknown][]) {
		const column = COLUMNS[key]
		if (!column) continue
		await db.run(
			'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
			[column, encode(key, value)],
		)
	}
}

/** The meta rows of a new project. */
export async function initMeta(db: Db, meta: ProjectMeta): Promise<void> {
	await db.run("INSERT INTO meta (key, value) VALUES ('format', ?)", [FORMAT])
	await writeMeta(db, meta)
}

export const metaHandlers = {
	getMeta(ctx: Ctx): Promise<ProjectMeta> {
		return readMeta(ctx.db)
	},

	async setMeta(ctx: Ctx, patch: Partial<ProjectMeta>): Promise<void> {
		if (typeof patch !== 'object' || patch === null)
			throw failure('invalid', 'patch is not an object')
		const keys = Object.keys(patch) as Key[]
		for (const key of keys) {
			if (FIXED.includes(key)) throw failure('invalid', `${key} cannot be changed`)
			if (!Object.hasOwn(COLUMNS, key)) throw failure('invalid', `unknown setting ${key}`)
		}
		if (keys.length === 0) return
		await ctx.db.transaction(async () => {
			await writeMeta(ctx.db, patch)
			// Everything but the caret position is part of what a backup holds (section 5). A patch
			// that sets the flag itself keeps its own value.
			if (keys.some((k) => k !== 'lastPosition') && !keys.includes('changedSinceBackup')) {
				await ctx.markChanged()
			}
		})
		if (keys.includes('title')) {
			// The change is committed; info.json is rewritten again at the next flush or close.
			await ctx.writeInfo().catch(() => {})
		}
	},
}
