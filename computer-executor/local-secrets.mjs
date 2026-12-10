// Where a local acceptance run gets its settings. Provider keys stay on the operator's machine: the environment first,
// then the private env file, then (E2B only, macOS only) the login Keychain item the cloud-computer smoke already uses.
// Returns the settings and where each came from; a value is never printed or written anywhere.
import { getE2BKeychainCredential } from '../cloud-computer/keychain.mjs';

export function localSettings({ fileEnv = {}, processEnv = process.env, platform = process.platform, readKeychain = getE2BKeychainCredential } = {}) {
  const env = {}, source = {};
  // An empty line in the file (`OPENAI_API_KEY=`) means "not here", never "blank out the environment".
  for (const [name, value] of Object.entries(fileEnv)) if (value) { env[name] = value; source[name] = 'file'; }
  for (const name of ['OPENAI_API_KEY', 'E2B_API_KEY']) if (processEnv[name]) { env[name] = processEnv[name]; source[name] = 'environment'; }
  if (!env.E2B_API_KEY && platform === 'darwin') {
    try { env.E2B_API_KEY = readKeychain(); source.E2B_API_KEY = 'keychain'; } catch { /* reported as missing by the caller */ }
  }
  return { env, source };
}
