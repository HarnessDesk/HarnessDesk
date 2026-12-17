/** Gestures use the original screenshot's pixels and timed samples on both platforms. */
export function phoneInput(target: Record<string, unknown>) {
  const ref = (name: string) => ({ $ref: `#/$defs/${name}` })
  const coordinate = { type: 'number', minimum: 0 }
  const duration = (value: number) => ({ type: 'integer', minimum: 1, maximum: 10000, default: value })
  const defs = {
    frameId: { type: 'string', minLength: 1, description: 'Copy the complete last field of the screenshot caption verbatim.' },
    coordinate,
    duration: { type: 'integer', minimum: 1, maximum: 10000 },
    point: { type: 'object', properties: { x: ref('coordinate'), y: ref('coordinate') }, required: ['x','y'], additionalProperties: false },
    sample: { type: 'object', properties: { x: ref('coordinate'), y: ref('coordinate'), tMs: { type: 'integer', minimum: 0, maximum: 10000 } }, required: ['x','y','tMs'], additionalProperties: false },
  }
  const pixelTarget = { ...target, frameId: ref('frameId') }
  const deviceTarget = target
  const gestures = [
    { name: 'long_press', kind: 'longPress', title: 'Long press the device', properties: { ...pixelTarget, x: ref('coordinate'), y: ref('coordinate'), durationMs: duration(750) }, required: ['x','y'], defaults: { durationMs: 750 } },
    { name: 'swipe', kind: 'swipe', title: 'Swipe the device', properties: { ...pixelTarget, from: ref('point'), to: ref('point'), durationMs: duration(350) }, required: ['from','to'], defaults: { durationMs: 350 } },
    { name: 'drag', kind: 'drag', title: 'Drag on the device', properties: { ...pixelTarget, path: { type: 'array', minItems: 2, maxItems: 600, items: ref('sample') } }, required: ['path'] },
    { name: 'pinch', kind: 'pinch', title: 'Pinch the device', properties: { ...pixelTarget, center: ref('point'), startDistance: { type: 'number', exclusiveMinimum: 0 }, endDistance: { type: 'number', exclusiveMinimum: 0 }, durationMs: duration(500) }, required: ['center','startDistance','endDistance'], defaults: { durationMs: 500 } },
    { name: 'rotate', kind: 'rotateDevice', title: 'Rotate the device', properties: { ...deviceTarget, orientation: { type: 'string', enum: ['portrait','portraitUpsideDown','landscapeLeft','landscapeRight'] } }, required: ['orientation'] },
  ] as const
  return { gestures, defs, pixelTarget, deviceTarget, ref, coordinate, duration }
}
