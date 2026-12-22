// Tree handlers (architecture.md sections 4.2 and 6.3): the node table.
import { docFromYdoc, emptySceneState, ydocFromStored } from '../../../model/convert'
import { plainText, statsOf } from '../../../model/text'
import type { NodeId, NodePatch, NodeRow, NodeStatus } from '../../../model/types'
import type { NewNode } from '../../protocol'
import { countedChange, setDayStart } from '../compact'
import type { Ctx } from '../context'
import { type Db, num, type SqlValue } from '../db'
import { failure } from '../errors'

const STATUSES: readonly NodeStatus[] = ['none', 'todo', 'draft', 'revised', 'done']

const COLUMNS =
	'id, parent_id, ord, kind, title, synopsis, status, labels, words, chars, blocks, created_at, updated_at, trashed_at'

function labelsOf(value: SqlValue): string[] {
	try {
		const parsed: unknown = JSON.parse(String(value))
		return Array.isArray(parsed) ? parsed.map(String) : []
	} catch {
		return []
	}
}

function rowToNode(row: SqlValue[]): NodeRow {
	return {
		id: String(row[0]),
		parentId: row[1] === null ? null : String(row[1]),
		ord: String(row[2]),
		kind: row[3] === 'folder' ? 'folder' : 'scene',
		title: String(row[4]),
		synopsis: String(row[5]),
		status: (STATUSES.includes(row[6] as NodeStatus) ? row[6] : 'none') as NodeStatus,
		labels: labelsOf(row[7] ?? '[]'),
		words: Number(row[8]),
		chars: Number(row[9]),
		blocks: Number(row[10]),
		createdAt: Number(row[11]),
		updatedAt: Number(row[12]),
		trashedAt: row[13] === null ? null : Number(row[13]),
	}
}

async function kindOf(db: Db, id: NodeId): Promise<'folder' | 'scene' | null> {
	const rows = await db.all('SELECT kind FROM node WHERE id = ?', [id])
	return rows.length === 0 ? null : rows[0]?.[0] === 'folder' ? 'folder' : 'scene'
}

async function requireNode(db: Db, id: NodeId): Promise<'folder' | 'scene'> {
	const kind = await kindOf(db, id)
	if (!kind) throw failure('not-found', `no node ${id}`)
	return kind
}

/** The parent must be null or an existing folder. */
async function requireParent(db: Db, parentId: NodeId | null): Promise<void> {
	if (parentId === null) return
	const kind = await kindOf(db, parentId)
	if (kind !== 'folder') throw failure('invalid', `parent ${parentId} is not a folder`)
}

function checkStatus(status: unknown): void {
	if (!STATUSES.includes(status as NodeStatus)) throw failure('invalid', `unknown status ${status}`)
}

function checkLabels(labels: unknown): void {
	if (!Array.isArray(labels) || labels.some((l) => typeof l !== 'string')) {
		throw failure('invalid', 'labels must be an array of strings')
	}
}

function checkNewNode(node: NewNode): void {
	if (typeof node !== 'object' || node === null) throw failure('invalid', 'a node is not an object')
	if (typeof node.id !== 'string' || node.id === '') throw failure('invalid', 'a node has no id')
	if (node.kind !== 'folder' && node.kind !== 'scene') {
		throw failure('invalid', `node ${node.id} has kind ${node.kind}`)
	}
	if (typeof node.ord !== 'string' || node.ord === '') {
		throw failure('invalid', `node ${node.id} has no order key`)
	}
	if (node.parentId !== null && typeof node.parentId !== 'string') {
		throw failure('invalid', `node ${node.id} has a bad parent`)
	}
	checkStatus(node.status ?? 'none')
	checkLabels(node.labels ?? [])
	if (node.state !== undefined && !(node.state instanceof Uint8Array)) {
		throw failure('invalid', `node ${node.id} has a state that is not bytes`)
	}
}

/** Parents before their children, so that every foreign key holds when its row is inserted. */
function parentsFirst(nodes: NewNode[]): NewNode[] {
	const ids = new Set(nodes.map((n) => n.id))
	if (ids.size !== nodes.length) throw failure('invalid', 'two new nodes have the same id')
	const done = new Set<NodeId>()
	const order: NewNode[] = []
	let left = nodes
	while (left.length > 0) {
		const next = left.filter(
			(n) => n.parentId === null || !ids.has(n.parentId) || done.has(n.parentId),
		)
		if (next.length === 0) throw failure('invalid', 'the new nodes form a cycle')
		for (const n of next) {
			order.push(n)
			done.add(n.id)
		}
		left = left.filter((n) => !done.has(n.id))
	}
	return order
}

/** Inserts nodes, and for each scene its document, plain text and statistics. */
export async function insertNodes(ctx: Ctx, nodes: NewNode[]): Promise<void> {
	const { db, profile } = ctx
	for (const node of parentsFirst(nodes)) {
		if (await kindOf(db, node.id)) throw failure('invalid', `node ${node.id} exists`)
		await requireParent(db, node.parentId)
		let stats = { words: 0, chars: 0, blocks: 1 }
		let text = ''
		let state: Uint8Array | null = null
		if (node.kind === 'scene') {
			state = node.state ?? emptySceneState(profile)
			let doc: ReturnType<typeof docFromYdoc>
			try {
				const ydoc = ydocFromStored(state, [])
				doc = docFromYdoc(ydoc, profile)
				ydoc.destroy()
			} catch (error) {
				throw failure(
					'invalid',
					`scene ${node.id} has a state that cannot be read: ${String(error)}`,
				)
			}
			text = plainText(doc)
			stats = statsOf(doc)
		}
		const now = ctx.env.now()
		await db.run(
			`INSERT INTO node (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[
				node.id,
				node.parentId,
				node.ord,
				node.kind,
				node.title ?? '',
				node.synopsis ?? '',
				node.status ?? 'none',
				JSON.stringify(node.labels ?? []),
				stats.words,
				stats.chars,
				stats.blocks,
				Number.isFinite(node.createdAt) ? node.createdAt : now,
				Number.isFinite(node.updatedAt) ? node.updatedAt : now,
				node.trashedAt ?? null,
			],
		)
		if (state) {
			await db.run('INSERT INTO doc_state (scene_id, seq, state) VALUES (?, 0, ?)', [
				node.id,
				state,
			])
			await db.run('INSERT INTO doc_text (scene_id, body) VALUES (?, ?)', [node.id, text])
		}
	}
}

/** Deletes free pages when they exceed 5 MB (section 6.2). Outside any transaction. */
async function vacuumIfWorthIt(db: Db): Promise<void> {
	const free = (await num(db, 'PRAGMA freelist_count')) * (await num(db, 'PRAGMA page_size'))
	if (free <= 5 * 1024 * 1024) return
	await db.exec('VACUUM')
	await db.all('PRAGMA wal_checkpoint(TRUNCATE)')
}

export const treeHandlers = {
	async loadTree(ctx: Ctx): Promise<NodeRow[]> {
		return (await ctx.db.all(`SELECT ${COLUMNS} FROM node`)).map(rowToNode)
	},

	/** With `asDayStart`, the nodes are a new project's content (an import): today starts with
	 * them in, so they are not counted as written today. */
	async createNodes(
		ctx: Ctx,
		nodes: NewNode[],
		options: { asDayStart?: boolean } = {},
	): Promise<void> {
		if (!Array.isArray(nodes)) throw failure('invalid', 'nodes is not an array')
		for (const node of nodes) checkNewNode(node)
		if (nodes.length === 0) return
		await ctx.db.transaction(async () => {
			if (options?.asDayStart === true) {
				await insertNodes(ctx, nodes)
				await setDayStart(ctx.db, ctx.env.now())
			} else await countedChange(ctx, () => insertNodes(ctx, nodes))
			await ctx.markChanged()
		})
	},

	async updateNode(ctx: Ctx, id: NodeId, patch: NodePatch): Promise<void> {
		if (typeof patch !== 'object' || patch === null)
			throw failure('invalid', 'patch is not an object')
		const sets: string[] = []
		const params: SqlValue[] = []
		for (const [key, value] of Object.entries(patch)) {
			if (value === undefined) continue
			if (key === 'title' || key === 'synopsis') {
				if (typeof value !== 'string') throw failure('invalid', `${key} is not a string`)
				sets.push(`${key} = ?`)
				params.push(value)
			} else if (key === 'status') {
				checkStatus(value)
				sets.push('status = ?')
				params.push(value as string)
			} else if (key === 'labels') {
				checkLabels(value)
				sets.push('labels = ?')
				params.push(JSON.stringify(value))
			} else {
				throw failure('invalid', `${key} cannot be changed by updateNode`)
			}
		}
		await ctx.db.transaction(async () => {
			await requireNode(ctx.db, id)
			if (sets.length === 0) return
			await ctx.db.run(`UPDATE node SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, [
				...params,
				ctx.env.now(),
				id,
			])
			await ctx.markChanged()
		})
	},

	async moveNode(ctx: Ctx, id: NodeId, parentId: NodeId | null, ord: string): Promise<void> {
		if (typeof ord !== 'string' || ord === '') throw failure('invalid', 'no order key')
		const { db } = ctx
		await db.transaction(async () => {
			await requireNode(db, id)
			await requireParent(db, parentId)
			// A node cannot move into itself or below itself.
			let at = parentId
			const seen = new Set<NodeId>()
			while (at !== null && !seen.has(at)) {
				if (at === id) throw failure('invalid', `${id} cannot move below itself`)
				seen.add(at)
				const row = await db.all('SELECT parent_id FROM node WHERE id = ?', [at])
				at = row[0]?.[0] === null || row[0]?.[0] === undefined ? null : String(row[0][0])
			}
			await countedChange(ctx, () =>
				db.run('UPDATE node SET parent_id = ?, ord = ?, updated_at = ? WHERE id = ?', [
					parentId,
					ord,
					ctx.env.now(),
					id,
				]),
			)
			await ctx.markChanged()
		})
	},

	async trashNode(ctx: Ctx, id: NodeId): Promise<void> {
		await ctx.db.transaction(async () => {
			await requireNode(ctx.db, id)
			await countedChange(ctx, () =>
				ctx.db.run('UPDATE node SET trashed_at = ? WHERE id = ?', [ctx.env.now(), id]),
			)
			await ctx.markChanged()
		})
	},

	async restoreNode(ctx: Ctx, id: NodeId): Promise<void> {
		await ctx.db.transaction(async () => {
			await requireNode(ctx.db, id)
			await countedChange(ctx, () =>
				ctx.db.run('UPDATE node SET trashed_at = NULL WHERE id = ?', [id]),
			)
			await ctx.markChanged()
		})
	},

	/** Commits the write queue first, so that updates queued before the purge are stored before
	 * their scene goes (section 6.4, step 6); later ones are discarded. */
	async purgeNodes(ctx: Ctx, ids: NodeId[]): Promise<void> {
		if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
			throw failure('invalid', 'ids is not an array of node ids')
		}
		try {
			await ctx.queue.commit()
		} catch {
			// Updates that could not be committed stay queued and are discarded once their scene
			// is gone; the purge goes ahead.
		}
		if (ids.length === 0) return
		await ctx.db.transaction(async () => {
			await countedChange(ctx, async () => {
				for (const id of ids) await ctx.db.run('DELETE FROM node WHERE id = ?', [id])
			})
			await ctx.markChanged()
		})
		for (const id of ids) ctx.queue.closed(id)
		try {
			await vacuumIfWorthIt(ctx.db)
		} catch {
			// The nodes are gone; reclaiming their space can wait for the next purge.
		}
	},
}
