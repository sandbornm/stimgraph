export function isDemoOnlyDeployment(read: (name: string) => string | undefined) {
  return read('STIMGRAPH_DEMO_ONLY') === 'true' && read('STIMGRAPH_TAILNET') !== 'true';
}

export function demoOnlyApiAllowed(pathname: string) {
  return pathname === '/api/health' || pathname === '/api/auth/x/status';
}
