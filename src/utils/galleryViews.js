// The gallery's view modes, as stored in the `side` option and in shared links.
export const FULL_SIDE = 'Dorsal and Ventral'
export const SPLIT_SIDE = 'Split (D | V)'
export const ENVELOPE_SIDE = 'Envelope + D | V'
export const VIEW_SIDES = [FULL_SIDE, ENVELOPE_SIDE, SPLIT_SIDE, 'Dorsal', 'Ventral']

// Modes whose wings are the half-dorsal, half-ventral composite.
export const isSplitSide = (side) => side === SPLIT_SIDE || side === ENVELOPE_SIDE

// One specimen across the page, with the predictions beside the wings. The envelope only ever
// shows here: in the two-column grid it would shrink the wings.
export const isFocusedView = (side, columns) => side === ENVELOPE_SIDE || (side === SPLIT_SIDE && String(columns) === '1')
