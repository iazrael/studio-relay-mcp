// Preview preparation/cancellation changes only ephemeral server cache; all
// other non-GET/HEAD requests still count as project-changing actions in UI tests.
export function projectWrite(req) {
  const path = new URL(req.url()).pathname;
  const method = req.method();
  if (method === 'POST' && /^\/api\/projects\/[^/]+\/timeline-preview$/.test(path)) return false;
  if (method === 'DELETE' && /^\/api\/projects\/[^/]+\/timeline-preview\/[a-f0-9]{64}$/.test(path)) return false;
  return !['GET','HEAD'].includes(method);
}
