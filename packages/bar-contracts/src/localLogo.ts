import { inflateSync } from 'node:zlib'

export const LOCAL_LOGO_MAX_BYTES = 128 * 1024
export const LOCAL_LOGO_MAX_DATA_URL_LENGTH = 174786
export const LOCAL_LOGO_MAX_DIMENSION = 1024
export const LOCAL_LOGO_MAX_PIXELS = 1_000_000

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const CRC_TABLE = new Uint32Array(256)
for (let index = 0; index < CRC_TABLE.length; index += 1) {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1)
  CRC_TABLE[index] = value >>> 0
}

function crc32(type: Buffer, data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of [type, data]) {
    for (const value of byte) crc = (CRC_TABLE[(crc ^ value) & 0xff] ^ (crc >>> 8)) >>> 0
  }
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * Validate the bounded, canonical PNG data URL used by local Bar branding.
 * Only non-interlaced 8-bit RGB/RGBA PNGs are accepted; the Settings picker
 * normalizes selected images through the browser canvas before submission.
 */
export function validateLocalLogoPngDataUrl(dataUrl: string): Buffer {
  if (typeof dataUrl !== 'string' || dataUrl.length > LOCAL_LOGO_MAX_DATA_URL_LENGTH
    || !dataUrl.startsWith('data:image/png;base64,')) {
    throw new Error('The local business logo must be a PNG image no larger than 128 KiB.')
  }
  const encoded = dataUrl.slice('data:image/png;base64,'.length)
  if (!encoded || encoded.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new Error('The local business logo has invalid or non-canonical PNG data.')
  }
  const image = Buffer.from(encoded, 'base64')
  if (image.length > LOCAL_LOGO_MAX_BYTES || image.toString('base64') !== encoded
    || image.length < 33 || !image.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('The local business logo is malformed or exceeds the 128 KiB limit.')
  }

  let offset = 8
  let chunkCount = 0
  let width = 0
  let height = 0
  let channels = 0
  let sawHeader = false
  let sawData = false
  let dataEnded = false
  let sawEnd = false
  const compressed: Buffer[] = []
  let compressedBytes = 0
  while (offset < image.length) {
    chunkCount += 1
    if (chunkCount > 64 || offset + 12 > image.length) throw new Error('The local business logo PNG chunks are incomplete.')
    const length = image.readUInt32BE(offset)
    if (length > LOCAL_LOGO_MAX_BYTES || offset + 12 + length > image.length) throw new Error('The local business logo PNG chunk length is invalid.')
    const type = image.subarray(offset + 4, offset + 8)
    if (!/^[A-Za-z]{4}$/.test(type.toString('ascii'))) throw new Error('The local business logo contains an invalid PNG chunk.')
    const data = image.subarray(offset + 8, offset + 8 + length)
    const expectedCrc = image.readUInt32BE(offset + 8 + length)
    if (crc32(type, data) !== expectedCrc) throw new Error('The local business logo PNG checksum is invalid.')
    const name = type.toString('ascii')

    if (!sawHeader) {
      if (name !== 'IHDR' || length !== 13) throw new Error('The local business logo PNG header is invalid.')
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      if (!width || !height || width > LOCAL_LOGO_MAX_DIMENSION || height > LOCAL_LOGO_MAX_DIMENSION
        || width * height > LOCAL_LOGO_MAX_PIXELS || data[8] !== 8 || ![2, 6].includes(data[9])
        || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
        throw new Error('The local business logo must be a non-interlaced RGB/RGBA PNG up to 1024 × 1024 pixels.')
      }
      channels = data[9] === 6 ? 4 : 3
      sawHeader = true
    } else if (name === 'IHDR' || name === 'acTL' || name === 'fcTL' || name === 'fdAT') {
      throw new Error('The local business logo PNG contains an unsupported or duplicate header.')
    }

    if (name === 'IDAT') {
      if (dataEnded || sawEnd) throw new Error('The local business logo PNG data chunks are out of order.')
      sawData = true
      compressedBytes += length
      if (compressedBytes > LOCAL_LOGO_MAX_BYTES) throw new Error('The local business logo PNG data exceeds the size limit.')
      compressed.push(data)
    } else if (name === 'IEND') {
      if (length !== 0 || !sawData || sawEnd) throw new Error('The local business logo PNG ending is invalid.')
      sawEnd = true
    } else if (name !== 'IHDR') {
      if (sawData) dataEnded = true
      // Unknown critical chunks change how pixels are decoded and are rejected.
      if (name[0] >= 'A' && name[0] <= 'Z' && name !== 'IEND') throw new Error('The local business logo uses an unsupported critical PNG chunk.')
    }

    offset += 12 + length
    if (sawEnd) {
      if (offset !== image.length) throw new Error('The local business logo PNG has trailing data.')
      break
    }
  }
  if (!sawHeader || !sawData || !sawEnd) throw new Error('The local business logo PNG is incomplete.')

  const expectedDecodedBytes = height * (width * channels + 1)
  const compressedData = Buffer.concat(compressed, compressedBytes)
  let decoded: Buffer
  try {
    const result = inflateSync(compressedData, { maxOutputLength: expectedDecodedBytes + 1, info: true })
    const inflated = result as unknown as { buffer: Buffer, engine: { bytesWritten: number } }
    if (inflated.engine.bytesWritten !== compressedData.length) throw new Error('The PNG stream has trailing compressed bytes.')
    decoded = inflated.buffer
  } catch {
    throw new Error('The local business logo PNG pixel data is invalid.')
  }
  if (decoded.length !== expectedDecodedBytes) throw new Error('The local business logo PNG pixel data does not match its dimensions.')
  const scanlineLength = width * channels + 1
  for (let row = 0; row < height; row += 1) {
    if (decoded[row * scanlineLength] > 4) throw new Error('The local business logo PNG uses an invalid pixel filter.')
  }
  return image
}
