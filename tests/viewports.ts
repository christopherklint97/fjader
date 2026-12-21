// The two viewports every browser test uses (architecture.md section 13).
export const phone = {
	viewport: { width: 390, height: 844 },
	deviceScaleFactor: 2,
	isMobile: true,
	hasTouch: true,
} as const

export const desktop = {
	viewport: { width: 1280, height: 800 },
	deviceScaleFactor: 1,
	isMobile: false,
	hasTouch: false,
} as const
