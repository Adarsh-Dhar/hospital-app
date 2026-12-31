// Map hospital-specific env vars to the shared protocol names. Next.js loads .env
// from this app directory (symlinked to the workspace .env).
if (process.env.NORTHSTAR_PRIVATE_KEY) {
  process.env.PRIVATE_KEY_PEM = Buffer.from(process.env.NORTHSTAR_PRIVATE_KEY, "base64").toString();
}
process.env.PUBLIC_URL ||= process.env.NORTHSTAR_PUBLIC_URL;
