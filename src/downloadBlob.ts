export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    // The browser consumes the Blob asynchronously after the click.
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}
