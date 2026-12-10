import crypto from 'node:crypto'

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((result, key) => {
      result[key] = canonicalize(value[key])
      return result
    }, {})
  }
  return value
}

export function checksumJson(value) {
  const canonical = JSON.stringify(canonicalize(value))
  return crypto.createHash('sha256').update(canonical).digest('hex')
}

export function checksumText(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex')
}
