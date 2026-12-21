/** The id of the build this code belongs to: the 7-character commit hash, with a time suffix
 * when the working tree was not clean (architecture.md section 11). */
export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'unbuilt'
