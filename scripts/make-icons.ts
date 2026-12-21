// Draws the app icons: an "F" monogram on the accent colour, written by this script so that the
// repository holds no third-party artwork.
//
//   bun scripts/make-icons.ts [dir]      writes into dir (default: public)
//
// The PNGs are drawn from the same shapes as the SVG, with 4 x 4 samples per pixel for smooth
// edges, and encoded without any image library.
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { deflateSync } from 'node:zlib'

/** The accent colour of tokens.css (light scheme) and the page background. */
export const BACKGROUND = [0x2c, 0x5a, 0x85] as const
export const FOREGROUND = [0xfa, 0xf8, 0xf4] as const

type Rect = readonly [x0: number, y0: number, x1: number, y1: number]

/** The letter, in a unit square: stem, top bar, middle bar. */
const LETTER: readonly Rect[] = [
	[0.34, 0.22, 0.45, 0.78],
	[0.34, 0.22, 0.7, 0.325],
	[0.34, 0.455, 0.63, 0.555],
]

export interface IconShape {
	/** Corner radius of the background as a share of the side; 0 fills the square. */
	radius: number
	/** The letter's scale about the centre (a maskable icon keeps it in the safe zone). */
	scale: number
}

export interface IconSpec {
	file: string
	size: number
	shape: IconShape
}

/** 'any' icons with rounded corners; the maskable and Apple icons fill the square, because the
 * platform cuts them to its own shape. */
export const ICONS: readonly IconSpec[] = [
	{ file: 'icon-192.png', size: 192, shape: { radius: 0.22, scale: 1 } },
	{ file: 'icon-512.png', size: 512, shape: { radius: 0.22, scale: 1 } },
	{ file: 'icon-maskable-512.png', size: 512, shape: { radius: 0, scale: 0.8 } },
	{ file: 'apple-touch-icon.png', size: 180, shape: { radius: 0, scale: 1 } },
]

const ANY: IconShape = { radius: 0.22, scale: 1 }

function letterRects(scale: number): Rect[] {
	const at = (v: number) => 0.5 + (v - 0.5) * scale
	return LETTER.map(([x0, y0, x1, y1]) => [at(x0), at(y0), at(x1), at(y1)] as const)
}

function insideRoundedSquare(x: number, y: number, radius: number): boolean {
	if (x < 0 || y < 0 || x > 1 || y > 1) return false
	if (radius === 0) return true
	const cx = Math.min(Math.max(x, radius), 1 - radius)
	const cy = Math.min(Math.max(y, radius), 1 - radius)
	return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2
}

/** RGBA pixels of one icon, row by row. */
export function drawIcon(size: number, shape: IconShape): Uint8Array {
	const pixels = new Uint8Array(size * size * 4)
	const rects = letterRects(shape.scale)
	const samples = 4
	for (let py = 0; py < size; py++) {
		for (let px = 0; px < size; px++) {
			let bg = 0
			let fg = 0
			for (let sy = 0; sy < samples; sy++) {
				for (let sx = 0; sx < samples; sx++) {
					const x = (px + (sx + 0.5) / samples) / size
					const y = (py + (sy + 0.5) / samples) / size
					if (!insideRoundedSquare(x, y, shape.radius)) continue
					bg++
					if (rects.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1)) fg++
				}
			}
			const i = (py * size + px) * 4
			const total = samples * samples
			if (bg === 0) continue
			// The letter lies inside the background, so the colour mixes over it and alpha is the
			// background's coverage.
			for (let c = 0; c < 3; c++) {
				const mix = (BACKGROUND[c] ?? 0) * (bg - fg) + (FOREGROUND[c] ?? 0) * fg
				pixels[i + c] = Math.round(mix / bg)
			}
			pixels[i + 3] = Math.round((255 * bg) / total)
		}
	}
	return pixels
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
	let c = n
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
	return c >>> 0
})

function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff
	for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8)
	return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length)
	const view = new DataView(out.buffer)
	view.setUint32(0, data.length)
	out.set(new TextEncoder().encode(type), 4)
	out.set(data, 8)
	view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
	return out
}

/** An 8-bit RGBA PNG. */
export function encodePng(size: number, pixels: Uint8Array): Uint8Array {
	const header = new Uint8Array(13)
	const view = new DataView(header.buffer)
	view.setUint32(0, size)
	view.setUint32(4, size)
	header.set([8, 6, 0, 0, 0], 8)
	const rows = new Uint8Array(size * (size * 4 + 1))
	for (let y = 0; y < size; y++) {
		rows[y * (size * 4 + 1)] = 0
		rows.set(pixels.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1)
	}
	const parts = [
		new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', header),
		chunk('IDAT', new Uint8Array(deflateSync(rows, { level: 9 }))),
		chunk('IEND', new Uint8Array()),
	]
	const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0))
	let offset = 0
	for (const part of parts) {
		out.set(part, offset)
		offset += part.length
	}
	return out
}

const hex = (rgb: readonly number[]) =>
	`#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`

/** The same icon as SVG, for the favicon. */
export function iconSvg(shape: IconShape = ANY): string {
	const s = 512
	const n = (v: number) => Math.round(v * s * 100) / 100
	const rects = letterRects(shape.scale)
		.map(
			([x0, y0, x1, y1]) =>
				`<rect x="${n(x0)}" y="${n(y0)}" width="${n(x1 - x0)}" height="${n(y1 - y0)}"/>`,
		)
		.join('')
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}"><title>Fjäder</title>` +
		`<rect width="${s}" height="${s}" rx="${n(shape.radius)}" fill="${hex(BACKGROUND)}"/>` +
		`<g fill="${hex(FOREGROUND)}">${rects}</g></svg>\n`
	)
}

if (import.meta.main) {
	const dir = process.argv[2] ?? 'public'
	for (const { file, size, shape } of ICONS) {
		writeFileSync(path.join(dir, file), encodePng(size, drawIcon(size, shape)))
	}
	writeFileSync(path.join(dir, 'icon.svg'), iconSvg())
	console.log(`icons written to ${dir}`)
}
