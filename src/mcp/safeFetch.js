// Downloads a file an agent names by address, for uploads through /mcp. https only, public addresses only (checked at
// connect time, so a name that changes its answer cannot slip through), a size cap and a time limit.
const https = require('https');
const dns = require('dns');
const net = require('net');

const blocked = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) blocked.addSubnet(ip, bits, 'ipv6');

const isPublic = (address, family) => !blocked.check(address, family === 6 ? 'ipv6' : 'ipv4');

function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, list) => {
    if (err) return callback(err);
    if (!list.length || !list.every((a) => isPublic(a.address, a.family))) return callback(new Error('That address is not a public one.'));
    return options && options.all ? callback(null, list) : callback(null, list[0].address, list[0].family);
  });
}

function checkUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('That is not a web address.'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Give an https address.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !isPublic(host, net.isIP(host))) throw new Error('That address is not a public one.');
  return url;
}

/** @returns {Promise<{buffer: Buffer, contentType: string, filename: string}>} */
function safeFetch(address, { maxBytes = 25 * 1024 * 1024, timeoutMs = 30000, redirects = 3 } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = checkUrl(address); } catch (err) { return reject(err); }
    const req = https.get(url, { lookup: safeLookup, signal: AbortSignal.timeout(timeoutMs) }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (!redirects) return reject(new Error('The file address redirects too many times.'));
        return safeFetch(new URL(res.headers.location, url).href, { maxBytes, timeoutMs, redirects: redirects - 1 }).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`The file address answered ${res.statusCode}.`)); }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) return req.destroy(new Error(`The file is bigger than ${Math.round(maxBytes / 1048576)} MB.`));
        return chunks.push(chunk);
      });
      res.on('error', reject);
      return res.on('end', () => resolve({
        buffer: Buffer.concat(chunks),
        contentType: String(res.headers['content-type'] || 'application/octet-stream').split(';')[0],
        filename: decodeURIComponent(url.pathname.split('/').pop() || 'file').slice(0, 120) || 'file',
      }));
    });
    req.on('error', reject);
  });
}

module.exports = { safeFetch, checkUrl, isPublic };
