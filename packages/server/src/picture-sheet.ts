import { crc32, deflateSync, inflateSync } from 'node:zlib'

interface Raster { width: number; height: number; data: Buffer }
export interface Box { x: number; y: number; width: number; height: number }
const signature = Buffer.from('89504e470d0a1a0a', 'hex')
const limit = 24_000_000

function chunk(tag: string, data: Buffer) {
  const bytes = Buffer.alloc(12 + data.length)
  bytes.writeUInt32BE(data.length)
  bytes.write(tag, 4)
  data.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

export function encode({ width, height, data }: Raster) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 6], 8)
  const stride = width * 4
  const lines = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) data.copy(lines, (stride + 1) * y + 1, stride * y, stride * (y + 1))
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(lines)), chunk('IEND', Buffer.alloc(0))])
}

export function dimensions(bytes: Buffer) {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(signature) || bytes.toString('ascii', 12, 16) !== 'IHDR')
    throw new Error('Expected a PNG screenshot.')
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
  if (!width || !height || width * height > limit) throw new Error('Use a smaller screenshot (up to 24 million pixels).')
  return { width, height }
}

// The capture tools produce 8-bit, non-interlaced scanlines. Never inflate beyond the declared raster.
export function decode(bytes: Buffer): Raster {
  const { width, height } = dimensions(bytes)
  const channels = [1, 0, 3, 1, 2, 0, 4][bytes[25]!]
  if (!channels || bytes[24] !== 8 || bytes[28] !== 0) throw new Error('Use a non-interlaced 8-bit screenshot.')
  const chunks: Buffer[] = []
  let palette: Buffer | undefined, alpha: Buffer | undefined
  for (let i = 8; i + 12 <= bytes.length;) {
    const end = i + 8 + bytes.readUInt32BE(i)
    if (end + 4 > bytes.length || crc32(bytes.subarray(i + 4, end)) !== bytes.readUInt32BE(end)) throw new Error('Damaged PNG.')
    const tag = bytes.toString('ascii', i + 4, i + 8), data = bytes.subarray(i + 8, end)
    if (tag === 'IDAT') chunks.push(data)
    if (tag === 'PLTE') palette = data
    if (tag === 'tRNS') alpha = data
    i = end + 4
  }
  const stride = width * channels + 1, length = stride * height
  const lines = inflateSync(Buffer.concat(chunks), { maxOutputLength: length })
  if (lines.length !== length) throw new Error('Incomplete PNG.')
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0, p = 0; y < height; y++) {
    const row = stride * y, filter = lines[row]!
    if (filter > 4) throw new Error('Unknown PNG filter.')
    for (let i = row + 1; i < row + stride; i++) {
      const a = i > row + channels ? lines[i - channels]! : 0
      const b = y ? lines[i - stride]! : 0
      const c = y && i > row + channels ? lines[i - stride - channels]! : 0
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c)
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      lines[i] = lines[i]! + (filter === 4 ? paeth : filter === 3 ? (a + b) >> 1 : filter === 2 ? b : filter === 1 ? a : 0)
    }
    for (let i = row + 1; i < row + stride; i += channels) {
      const first = lines[i]!
      if (bytes[25] === 3) {
        if (!palette || first * 3 + 2 >= palette.length) throw new Error('Missing PNG palette.')
        data[p++] = palette[first * 3]!
        data[p++] = palette[first * 3 + 1]!
        data[p++] = palette[first * 3 + 2]!
        data[p++] = alpha?.[first] ?? 255
      } else {
        data[p++] = first
        data[p++] = channels < 3 ? first : lines[i + 1]!
        data[p++] = channels < 3 ? first : lines[i + 2]!
        data[p++] = channels % 2 ? 255 : lines[i + channels - 1]!
      }
    }
  }
  return { width, height, data }
}

// Cluster changed pixels on a coarse grid, keeping exact bounds and a bounded number of outlines.
function changes(left: Raster, right: Raster) {
  const { width, height, data } = right
  const size = Math.max(8, Math.ceil(Math.max(width, height) / 64))
  const cells = new Map<number, Box>()
  let changed = 0
  for (let i = 0; i < data.length; i += 4) {
    if (Math.abs(left.data[i]! - data[i]!) <= 12 && Math.abs(left.data[i+1]! - data[i+1]!) <= 12 &&
      Math.abs(left.data[i+2]! - data[i+2]!) <= 12 && Math.abs(left.data[i+3]! - data[i+3]!) <= 12) continue
    changed++
    const x = (i / 4) % width, y = Math.floor(i / 4 / width)
    const key = Math.floor(y / size) * 100 + Math.floor(x / size)
    const box = cells.get(key)
    if (!box) cells.set(key, { x, y, width: 1, height: 1 })
    else {
      box.width = Math.max(x + 1, box.x + box.width) - Math.min(x, box.x)
      box.x = Math.min(x, box.x)
      box.height = y - box.y + 1
    }
  }
  const boxes: Box[] = []
  for (const [key, box] of cells) {
    const queue = [key]
    cells.delete(key)
    for (const k of queue) for (const delta of [-101,-100,-99,-1,1,99,100,101]) {
      const next = cells.get(k + delta)
      if (!next) continue
      cells.delete(k + delta)
      queue.push(k + delta)
      merge(box, next)
    }
    boxes.push(box)
  }
  boxes.sort((a, b) => b.width * b.height - a.width * a.height)
  while (boxes.length > 8) {
    const small = boxes.pop()!
    const distance = (b: Box) => Math.abs(b.x - small.x) + Math.abs(b.y - small.y)
    merge(boxes.reduce((a,b) => distance(a) < distance(b) ? a : b), small)
  }
  for (const box of boxes) {
    for (let y = box.y; y < box.y + box.height; y++) for (let x = box.x; x < box.x + box.width; x++) {
      if (Math.min(x - box.x, box.x + box.width - 1 - x, y - box.y, box.y + box.height - 1 - y) < 2)
        data.writeUInt32BE(0xf32b46ff, (y * width + x) * 4)
    }
  }
  return { boxes, changedShare: changed / (width * height) }
}

function merge(a: Box, b: Box) {
  a.width = Math.max(a.x + a.width, b.x + b.width) - Math.min(a.x, b.x)
  a.height = Math.max(a.y + a.height, b.y + b.height) - Math.min(a.y, b.y)
  a.x = Math.min(a.x, b.x)
  a.y = Math.min(a.y, b.y)
}

// Five columns, seven bits per column. Fixed glyphs keep headless output independent of installed fonts.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -_./:!?+()#'
const glyphs = [
  '7e0909097e','7f49494936','3e41414122','7f4141221c','7f49494941','7f09090901','3e41495132',
  '7f0808087f','00417f4100','2040413f01','7f08142241','7f40404040','7f020c027f','7f0408107f',
  '3e4141413e','7f09090906','3e4151215e','7f09192946','2649494932','01017f0101','3f4040403f',
  '1f2040201f','7f2018207f','6314081463','0304780403','6151494543',
  '3e4549513e','00427f4000','4261514946','2141454b31','1814127f10','2745454539','3c4a494930',
  '0171090503','3649494936','064949291e','0000000000','0808080808','4040404040','0060600000',
  '2010080402','0036360000','00005f0000','0201510906','08083e0808','001c224100','0041221c00','147f147f14',
].map(s => Buffer.from(s, 'hex'))

export function sheet(inputs: Buffer[], labels: string[], mark = false) {
  if (inputs.length < 2 || inputs.length > 9 || inputs.length !== labels.length ||
    labels.some(label => typeof label !== 'string' || !label.trim() || label.length > 48 || [...label.toUpperCase()].some(c => !alphabet.includes(c))))
    throw new Error('Give 2–9 pictures with short labels using letters A–Z, digits, spaces or simple punctuation.')
  const sizes = inputs.map(dimensions)
  const cols = Math.ceil(Math.sqrt(inputs.length))
  const cell = Math.max(...sizes.map(s => s.width), ...labels.map(s => s.length * 12 + 8))
  const h = Math.max(...sizes.map(s => s.height)) + 28
  const width = cell * cols, height = h * Math.ceil(inputs.length / cols)
  if (width * height > limit) throw new Error('Choose smaller pictures for this sheet.')
  const data = Buffer.alloc(width * height * 4, 255)
  let first: Raster | undefined, diff: ReturnType<typeof changes> | undefined
  inputs.forEach((bytes, index) => {
    const raster = decode(bytes)
    if (mark && inputs.length === 2) {
      if (!index) first = raster
      else if (first && first.width === raster.width && first.height === raster.height) diff = changes(first, raster)
    }
    const x = index % cols * cell, y = Math.floor(index / cols) * h
    for (let j = 0; j < raster.height; j++) raster.data.copy(data,
      ((y + j) * width + x + Math.floor((cell - raster.width) / 2)) * 4, j * raster.width * 4, (j + 1) * raster.width * 4)
    const label = labels[index]!.toUpperCase()
    const start = x + Math.floor((cell - label.length * 12) / 2)
    for (const [n, c] of [...label].entries()) {
      const glyph = glyphs[alphabet.indexOf(c)]!
      for (let dx = 0; dx < 10; dx++) for (let dy = 0; dy < 14; dy++) {
        if (glyph[dx >> 1]! & (1 << (dy >> 1)))
          data.writeUInt32BE(0x202020ff, ((y + h - 21 + dy) * width + start + n * 12 + dx) * 4)
      }
    }
  })
  return { png: encode({ width, height, data }), ...diff as ReturnType<typeof changes> | undefined }
}
