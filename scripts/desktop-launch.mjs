import { resolve } from 'node:path'

// All smoke suites must use the same binary, sandbox and credential backend.
export function desktopLaunch(env) {
  const args = [
    ...(env.POSTERN_TEST_NO_SANDBOX ? ['--no-sandbox'] : []),
    ...(env.POSTERN_TEST_ARGS?.split(/\s+/).filter(Boolean) ?? [])
  ]
  if (env.POSTERN_EXECUTABLE) return { env, args, executablePath: resolve(env.POSTERN_EXECUTABLE) }
  return { env, args: [...args, '.'] }
}
