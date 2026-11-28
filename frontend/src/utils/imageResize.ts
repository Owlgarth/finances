/** Longest edge a receipt photo keeps; a larger photo is redrawn to it. */
const RECEIPT_MAX_EDGE = 2400

/** JPEG quality of a redrawn photo. */
const JPEG_QUALITY = 0.85

/** Inputs that are redrawn. Everything else, PDF and HEIC included, is sent as it is. */
const REDUCIBLE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

/** The upload name of a redrawn photo: the original name without its extension, then `.jpg`. */
function jpegName(name: string): string {
  const base = name.replace(/\.[^./]*$/, '').slice(0, 200)
  return `${base || 'receipt'}.jpg`
}

/**
 * Reduces a photo before upload so it sends quickly on mobile data: a JPEG,
 * PNG or WebP above 2400 px on the long edge comes back as a JPEG of at most
 * 2400 px, turned the way its EXIF orientation says, on a white background.
 * Any other file, a photo that is already small enough, and any failure (an
 * undecodable file, a browser without the API) return the original File
 * untouched: a slower upload is better than no receipt.
 */
export async function reduceReceiptPhoto(file: File): Promise<File> {
  if (!REDUCIBLE_TYPES.has(file.type)) return file
  try {
    const source = await createImageBitmap(file, { imageOrientation: 'from-image' })
    try {
      const longEdge = Math.max(source.width, source.height)
      if (longEdge <= RECEIPT_MAX_EDGE) return file
      const scale = RECEIPT_MAX_EDGE / longEdge
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(source.width * scale)
      canvas.height = Math.round(source.height * scale)
      const context = canvas.getContext('2d')
      if (!context) return file
      // JPEG has no alpha channel: without the fill, a transparent PNG or
      // WebP area would turn black. White is the colour of paper, not a
      // theme token.
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(source, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY))
      if (!blob) return file
      return new File([blob], jpegName(file.name), { type: 'image/jpeg', lastModified: file.lastModified })
    } finally {
      source.close()
    }
  } catch {
    // Undecodable bytes or a missing API: the original is the safe answer.
    return file
  }
}
