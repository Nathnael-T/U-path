require("dotenv").config();

const fs = require("node:fs");
const tls = require("node:tls");
const { Client } = require("pg");
const CA_CERTIFICATE_PATH = process.env.DATABASE_CA_CERT_PATH;
const CA_CERTIFICATE_BASE64 = process.env.DATABASE_CA_CERT_PEM_BASE64;

function resolveCertificate() {
  if (CA_CERTIFICATE_PATH && CA_CERTIFICATE_BASE64) {
    throw new Error();
  }
  if (CA_CERTIFICATE_BASE64) {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(CA_CERTIFICATE_BASE64)) {
      throw new Error();
    }
    const certificate = Buffer.from(CA_CERTIFICATE_BASE64, "base64").toString("utf8");
    if (!certificate.includes("-----BEGIN CERTIFICATE-----")
      || !certificate.includes("-----END CERTIFICATE-----")
      || /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(certificate)) {
      throw new Error();
    }
    return certificate;
  }
  if (!CA_CERTIFICATE_PATH) throw new Error();
  return fs.readFileSync(CA_CERTIFICATE_PATH, "utf8");
}

function connectionStringWithoutSslParameters(connectionString) {
  const parsed = new URL(connectionString);
  for (const key of [...parsed.searchParams.keys()]) {
    if (key.toLowerCase().startsWith("ssl")) {
      parsed.searchParams.delete(key);
    }
  }
  return parsed.toString();
}

async function verifyIdentity(environmentVariable, expectedRole) {
  let client;
  let currentUser = null;
  let sessionUser = null;
  let passed = false;

  try {
    const connectionString = process.env[environmentVariable];
    if (!connectionString) throw new Error();
    const ca = resolveCertificate();
    client = new Client({
      connectionString: connectionStringWithoutSslParameters(connectionString),
      connectionTimeoutMillis: 10_000,
      ssl: {
        ca,
        rejectUnauthorized: true,
        checkServerIdentity: tls.checkServerIdentity,
      },
    });

    await client.connect();
    const result = await client.query("SELECT current_user, session_user;");
    currentUser = result.rows[0]?.current_user ?? null;
    sessionUser = result.rows[0]?.session_user ?? null;
    passed = currentUser === expectedRole && sessionUser === expectedRole;
  } catch {
    passed = false;
  } finally {
    if (client) {
      try {
        await client.end();
      } catch {
        // Do not print connection details or mask the identity result.
      }
    }
  }

  console.log(JSON.stringify({
    environmentVariable,
    expectedRole,
    current_user: currentUser,
    session_user: sessionUser,
    status: passed ? "PASS" : "FAIL",
  }));

  return passed;
}

async function main() {
  const checks = [
    ["API_DATABASE_URL", "upath_api"],
    ["WORKER_DATABASE_URL", "upath_worker"],
    ["DIRECT_DATABASE_URL", "upath_migration_owner"],
  ];

  let allPassed = true;
  for (const [environmentVariable, expectedRole] of checks) {
    const passed = await verifyIdentity(environmentVariable, expectedRole);
    if (!passed) allPassed = false;
  }

  if (!allPassed) process.exitCode = 1;
}

main().catch(() => {
  process.exitCode = 1;
});
