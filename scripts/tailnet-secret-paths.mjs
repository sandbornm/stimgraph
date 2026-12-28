export function isSecretEnvPath(relative) {
  return relative.split('/').some((part) => part === '.env' || (part.startsWith('.env.') && part !== '.env.example')
    || part === '.dev.vars' || (part.startsWith('.dev.vars.') && part !== '.dev.vars.example'));
}
