export function destination(auth: { region: string | undefined; endpoint: string | undefined }) {
  if (!auth.region || !/^[a-z]{2}(?:-gov)?-[a-z]+-\d$/.test(auth.region)) {
    throw new Error('Choose a valid S3 region.');
  }
  const aws = `https://s3.${auth.region}.amazonaws.com${auth.region.startsWith('cn-') ? '.cn' : ''}/`;
  if (auth.endpoint && !URL.canParse(auth.endpoint)) throw new Error('Use a valid S3 endpoint.');
  const endpoint = new URL(auth.endpoint || aws);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password ||
      endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
    throw new Error('Use an S3 endpoint without a path, credentials or query.');
  }
  const raw = process.env['AP_EGRESS_PROXY_URL'];
  if (raw && !URL.canParse(raw)) throw new Error('The platform S3 egress proxy is not configured correctly.');
  const proxy = process.env['AP_NETWORK_MODE'] === 'STRICT' && raw ? new URL(raw) : undefined;
  if (proxy && (proxy.protocol !== 'http:' || proxy.hostname !== '127.0.0.1' || !proxy.port ||
      proxy.pathname !== '/' || proxy.username || proxy.password || proxy.search || proxy.hash)) {
    throw new Error('The platform S3 egress proxy is not configured correctly.');
  }
  // Custom destinations require the worker's filtering proxy; never silently bypass it.
  if (!proxy && endpoint.href !== aws) {
    throw new Error('Custom S3 endpoints require the platform filtering proxy. Leave Endpoint blank for AWS.');
  }
  return { endpoint: endpoint.href, proxy: proxy?.href };
}
