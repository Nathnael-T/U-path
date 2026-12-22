import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client.ts'
import fs from 'node:fs'
import tls from 'node:tls'

export class CertificateConfigurationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'CertificateConfigurationError'
  }
}

function validatePemCertificate(certificate) {
  if (typeof certificate !== 'string'
    || !certificate.includes('-----BEGIN CERTIFICATE-----')
    || !certificate.includes('-----END CERTIFICATE-----')) {
    throw new CertificateConfigurationError(
      'Database CA certificate must be valid PEM certificate content.',
    )
  }
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(certificate)) {
    throw new CertificateConfigurationError(
      'Database CA certificate must not contain a private key.',
    )
  }
  return certificate
}

export function resolveDatabaseCaCertificate({
  caCertificatePath,
  caCertificateBase64,
  readFile = fs.readFileSync,
} = {}) {
  const pathValue = typeof caCertificatePath === 'string'
    ? caCertificatePath.trim()
    : ''
  const base64Value = typeof caCertificateBase64 === 'string'
    ? caCertificateBase64.trim()
    : ''

  if (!pathValue && !base64Value) return undefined
  if (pathValue && base64Value) {
    throw new CertificateConfigurationError(
      'Configure only one database CA source: DATABASE_CA_CERT_PATH or DATABASE_CA_CERT_PEM_BASE64.',
    )
  }

  if (base64Value) {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64Value) || base64Value.length % 4 === 1) {
      throw new CertificateConfigurationError(
        'DATABASE_CA_CERT_PEM_BASE64 must contain valid base64 certificate data.',
      )
    }
    let certificate
    try {
      certificate = Buffer.from(base64Value, 'base64').toString('utf8')
      if (Buffer.from(certificate, 'utf8').length === 0) {
        throw new Error('empty')
      }
    } catch {
      throw new CertificateConfigurationError(
        'DATABASE_CA_CERT_PEM_BASE64 must contain valid base64 certificate data.',
      )
    }
    return validatePemCertificate(certificate)
  }

  try {
    return validatePemCertificate(readFile(pathValue, 'utf8'))
  } catch (error) {
    if (error instanceof CertificateConfigurationError) throw error
    throw new CertificateConfigurationError(
      'DATABASE_CA_CERT_PATH could not be read.',
    )
  }
}

export function createPrismaClient(connectionString, options = {}) {
  const poolMaximum = Number.isInteger(options.poolMaximum) ? options.poolMaximum : undefined
  const caCertificate = resolveDatabaseCaCertificate({
    caCertificatePath: options.caCertificatePath || process.env.DATABASE_CA_CERT_PATH,
    caCertificateBase64: options.caCertificateBase64 || process.env.DATABASE_CA_CERT_PEM_BASE64,
  })

  let adapterConnectionString = connectionString
  let ssl
  if (caCertificate) {
    const parsed = new URL(connectionString)
    for (const key of [...parsed.searchParams.keys()]) {
      if (key.toLowerCase().startsWith('ssl')) parsed.searchParams.delete(key)
    }
    adapterConnectionString = parsed.toString()
    ssl = {
      ca: caCertificate,
      rejectUnauthorized: true,
      checkServerIdentity: tls.checkServerIdentity,
    }
  }

  const adapter = new PrismaPg({
    connectionString: adapterConnectionString,
    ...(poolMaximum ? { max: poolMaximum } : {}),
    ...(ssl ? { ssl } : {}),
  })
  return new PrismaClient({ adapter })
}
