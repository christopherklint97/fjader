// The prebuilt browser bundle of mammoth (no bundler resolution of its Node dependencies), with
// the types of the package.
declare module 'mammoth/mammoth.browser.min.js' {
	const mammoth: typeof import('mammoth')
	export default mammoth
}
