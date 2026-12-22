import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  CertificateConfigurationError,
  resolveDatabaseCaCertificate,
} from '../src/config/database.js'

const pem = [
  '-----BEGIN CERTIFICATE-----',
  'ZmFrZS1jZXJ0aWZpY2F0ZS1kYXRh',
  '-----END CERTIFICATE-----',
].join('\n')

test('loads a database CA certificate from a PEM file path', () => {
  assert.equal(
    resolveDatabaseCaCertificate({
      caCertificatePath: '/secure/neon-ca.pem',
      readFile: (path, encoding) => {
        assert.equal(path, '/secure/neon-ca.pem')
        assert.equal(encoding, 'utf8')
        return pem
      },
    }),
    pem,
  )
})

test('loads a database CA certificate from base64 PEM environment content', () => {
  const base64 = Buffer.from(pem, 'utf8').toString('base64')
  assert.equal(
    resolveDatabaseCaCertificate({ caCertificateBase64: base64 }),
    pem,
  )
})

test('allows missing certificate configuration to use the runtime connection settings', () => {
  assert.equal(resolveDatabaseCaCertificate(), undefined)
})

test('rejects conflicting certificate input methods', () => {
  assert.throws(
    () => resolveDatabaseCaCertificate({
      caCertificatePath: '/secure/neon-ca.pem',
      caCertificateBase64: Buffer.from(pem).toString('base64'),
    }),
    CertificateConfigurationError,
  )
})

test('rejects invalid, malformed, unreadable, and private-key certificate data', () => {
  assert.throws(
    () => resolveDatabaseCaCertificate({ caCertificateBase64: '%%%not-base64%%%' }),
    /valid base64/,
  )
  assert.throws(
    () => resolveDatabaseCaCertificate({ caCertificateBase64: Buffer.from('not a certificate').toString('base64') }),
    /valid PEM/,
  )
  assert.throws(
    () => resolveDatabaseCaCertificate({
      caCertificatePath: '/missing/ca.pem',
      readFile: () => {
        throw new Error('ENOENT')
      },
    }),
    /could not be read/,
  )
  assert.throws(
    () => resolveDatabaseCaCertificate({
      caCertificateBase64: Buffer.from([
        '-----BEGIN CERTIFICATE-----',
        'ZmFrZS1jZXJ0aWZpY2F0ZS1kYXRh',
        '-----END CERTIFICATE-----',
        '-----BEGIN PRIVATE KEY-----',
        'c2VjcmV0',
        '-----END PRIVATE KEY-----',
      ].join('\n')).toString('base64'),
    }),
    /must not contain a private key/,
  )
})

test('Prisma CLI, client, and adapter versions are aligned at 7.10.1', () => {
  const packageJson = JSON.parse(
    fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  )
  const packageLock = JSON.parse(
    fs.readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'),
  )

  assert.equal(packageJson.devDependencies.prisma, '7.10.1')
  assert.equal(packageJson.dependencies['@prisma/client'], '^7.10.1')
  assert.equal(packageJson.dependencies['@prisma/adapter-pg'], '^7.10.1')
  assert.equal(packageLock.packages['node_modules/prisma'].version, '7.10.1')
  assert.equal(packageLock.packages['node_modules/@prisma/client'].version, '7.10.1')
  assert.equal(packageLock.packages['node_modules/@prisma/adapter-pg'].version, '7.10.1')
})
