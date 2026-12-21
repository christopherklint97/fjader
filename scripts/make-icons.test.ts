// The committed icons are what scripts/make-icons.ts draws (run it again after changing it).
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import { drawIcon, ICONS, iconSvg } from './make-icons'

const PUBLIC = path.join(import.meta.dir, '..', 'public')

/** Size and RGBA pixels of a PNG written by encodePng (one IDAT, filter 0 on every row). */
function decode(png: Uint8Array): { size: number; pixels: Uint8Array } {
	const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
	let offset = 8
	let size = 0
	let data = new Uint8Array()
	while (offset < png.length) {
		const length = view.getUint32(offset)
		const type = new TextDecoder().decode(png.subarray(offset + 4, offset + 8))
		const body = png.subarray(offset + 8, offset + 8 + length)
		if (type === 'IHDR') size = new DataView(body.buffer, body.byteOffset).getUint32(0)
		if (type === 'IDAT') data = new Uint8Array(inflateSync(body))
		offset += 12 + length
	}
	const pixels = new Uint8Array(size * size * 4)
	for (let y = 0; y < size; y++) {
		const row = y * (size * 4 + 1)
		if (data[row] !== 0) throw new Error(`row ${y} uses PNG filter ${data[row]}`)
		pixels.set(data.subarray(row + 1, row + 1 + size * 4), y * size * 4)
	}
	return { size, pixels }
}

describe('icons', () => {
	for (const { file, size, shape } of ICONS) {
		test(`${file} is the drawn ${size} px icon`, () => {
			const decoded = decode(new Uint8Array(readFileSync(path.join(PUBLIC, file))))
			expect(decoded.size).toBe(size)
			expect(Buffer.from(decoded.pixels).equals(Buffer.from(drawIcon(size, shape)))).toBe(true)
		})
	}

	test('the maskable and Apple icons are opaque; the letter of the maskable one is in the safe zone', () => {
		for (const { size, shape } of ICONS.filter((icon) => icon.shape.radius === 0)) {
			const pixels = drawIcon(size, shape)
			const transparent = pixels.filter((value, i) => i % 4 === 3 && value !== 255)
			expect(transparent.length).toBe(0)
		}
		const maskable = ICONS.find((icon) => icon.file === 'icon-maskable-512.png')
		if (!maskable) throw new Error('no maskable icon')
		const { size } = maskable
		const pixels = drawIcon(size, maskable.shape)
		// Every pixel of the letter lies within the central circle of radius 40 percent.
		let farthest = 0
		for (let y = 0; y < size; y++) {
			for (let x = 0; x < size; x++) {
				if ((pixels[(y * size + x) * 4] ?? 0) < 0x80) continue
				farthest = Math.max(farthest, Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2))
			}
		}
		expect(farthest).toBeGreaterThan(0)
		expect(farthest).toBeLessThanOrEqual(size * 0.4)
	})

	test('icon.svg is the drawn SVG', () => {
		expect(readFileSync(path.join(PUBLIC, 'icon.svg'), 'utf8')).toBe(iconSvg())
	})
})
