import { expect, it } from 'vitest'
import { frameTapPoint } from './simulator-frame'

const frame = { width: 1320, height: 2868 }

it('maps a click on the shown frame to device pixels', () => {
  // The frame is drawn at half size in a box of exactly that size.
  const box = { left: 100, top: 50, width: 660, height: 1434 }
  expect(frameTapPoint(box, frame, 100, 50)).toEqual({ x: 0, y: 0 })
  expect(frameTapPoint(box, frame, 430, 767)).toEqual({ x: 660, y: 1434 })
  expect(frameTapPoint(box, frame, 759, 1483)).toEqual({ x: 1318, y: 2866 })
})

it('ignores the margin around a frame that does not fill its box', () => {
  const box = { left: 0, top: 0, width: 1000, height: 1434 }
  // 660 wide, centred: 170 px of margin each side.
  expect(frameTapPoint(box, frame, 100, 100)).toBeNull()
  expect(frameTapPoint(box, frame, 170, 0)).toEqual({ x: 0, y: 0 })
  expect(frameTapPoint(box, frame, 830, 10)).toBeNull()
  expect(frameTapPoint(box, frame, 500, 1434)).toBeNull()
})

it('refuses a box or frame with no size', () => {
  expect(frameTapPoint({ left: 0, top: 0, width: 0, height: 0 }, frame, 1, 1)).toBeNull()
  expect(frameTapPoint({ left: 0, top: 0, width: 10, height: 10 }, { width: 0, height: 5 }, 1, 1)).toBeNull()
})
