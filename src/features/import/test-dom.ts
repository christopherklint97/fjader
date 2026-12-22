// Gives the unit tests a DOMParser (bun has none), as the browser does: an inert parser whose
// documents run no script and load nothing. Imported for its effect, by tests only.
import { Window } from 'happy-dom'

const window = new Window()
;(globalThis as unknown as { DOMParser: unknown }).DOMParser = window.DOMParser
