/** Where a click on the shown frame lands on the device, in the screenshot's own pixels (what `ios_tap` takes). */
export interface FrameSize { readonly width: number; readonly height: number }
export interface BoxRect { readonly left: number; readonly top: number; readonly width: number; readonly height: number }

/**
 * The frame is drawn `object-fit: contain` inside its box, so a click on the empty margin of a box wider or taller
 * than the picture is not a tap. Returns whole device pixels, or null for a click off the picture.
 */
export const frameTapPoint = (box: BoxRect, frame: FrameSize, clientX: number, clientY: number): { x: number; y: number } | null => {
  if (box.width <= 0 || box.height <= 0 || frame.width <= 0 || frame.height <= 0) return null
  const scale = Math.min(box.width / frame.width, box.height / frame.height)
  const drawnWidth = frame.width * scale
  const drawnHeight = frame.height * scale
  const x = (clientX - box.left - (box.width - drawnWidth) / 2) / scale
  const y = (clientY - box.top - (box.height - drawnHeight) / 2) / scale
  if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return null
  return { x: Math.floor(x), y: Math.floor(y) }
}
