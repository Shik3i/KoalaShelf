// @ts-nocheck
// Dynamic, allowlisted, SSRF-protected Audiobookshelf reverse proxy for multi-server web deployments.
// Listens on 127.0.0.1:8081 behind Caddy and proxies /_abs/<encoded-origin>/<abs-path>
// strictly for origins listed in ABS_PROXY_ALLOWED_ORIGINS (fail-closed by default).
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { pathToFileURL } from 'node:url';

const PORT = Number(process.env.ABS_PROXY_PORT || 8081);
const HOST = process.env.ABS_PROXY_HOST || '127.0.0.1';
const ALLOW_PRIVATE = process.env.ABS_ALLOW_PRIVATE_PROXY === 'true';
const ENABLED = process.env.ABS_ENABLE_DYNAMIC_PROXY !== 'false';
const RAW_ALLOWED_ORIGINS = process.env.ABS_PROXY_ALLOWED_ORIGINS ?? '';

const ALLOWED_PATH = /^\/(status|login|logout)(\?|$)|^\/(api|auth|hls|public|feed|socket\.io)\//;
const IMAGE_PATH = /^\/api\/(items\/[^/]+\/cover|authors\/[^/]+\/image)(\?|$)/;
const BLOCKED_PORTS = new Set([
	22, 23, 25, 110, 143, 465, 587, 993, 995, 3306, 5432, 6379, 11211, 27017
]);
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 600;

const REQ_HEADERS = [
	'authorization',
	'content-type',
	'content-length',
	'accept',
	'accept-encoding',
	'range',
	'if-range',
	'if-none-match',
	'if-modified-since',
	'x-return-tokens',
	'x-refresh-token',
	'user-agent'
];

const RES_HEADERS = [
	'content-type',
	'content-length',
	'content-encoding',
	'content-range',
	'accept-ranges',
	'etag',
	'last-modified',
	'content-disposition'
];

const DANGEROUS_CONTENT_TYPES = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml)\b/i;

/** Parse an IPv4 address string into four octets, or null when invalid. */
function parseIpv4(ip) {
	if (!net.isIPv4(ip)) return null;
	const parts = ip.split('.').map(Number);
	return parts.length === 4 && parts.every((n) => n >= 0 && n <= 255) ? parts : null;
}

/** Expand an IPv6 address (including :: and dotted-quad IPv4 tail) to eight 16-bit groups. */
function expandIpv6(ip) {
	let s = ip.split('%')[0].toLowerCase();
	const lastColon = s.lastIndexOf(':');
	if (lastColon !== -1 && s.includes('.')) {
		const v4 = parseIpv4(s.slice(lastColon + 1));
		if (!v4) return null;
		const hi = ((v4[0] << 8) | v4[1]).toString(16);
		const lo = ((v4[2] << 8) | v4[3]).toString(16);
		s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
	}
	const halves = s.split('::');
	if (halves.length > 2) return null;
	const left = halves[0] ? halves[0].split(':') : [];
	const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
	if (halves.length === 1 && left.length !== 8) return null;
	const missing = 8 - left.length - right.length;
	if (missing < 0) return null;
	const groups = [...left, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...right];
	if (groups.length !== 8) return null;
	const nums = groups.map((g) => {
		if (!/^[0-9a-f]{1,4}$/.test(g)) return NaN;
		return parseInt(g, 16);
	});
	return nums.some((n) => Number.isNaN(n)) ? null : nums;
}

function isPrivateIpv4Octets(a, b, c) {
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
	if (a === 169 && b === 254) return true; // Link-local / Cloud metadata
	if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
	if (a === 192 && b === 168) return true; // RFC 1918
	if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
	if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true;
	if (a === 203 && b === 0 && c === 113) return true;
	if (a >= 224) return true; // Multicast & reserved
	return false;
}

/** Returns true if an IPv4 or IPv6 address belongs to a loopback, private, link-local, or reserved range. */
export function isPrivateIp(ip) {
	const clean = String(ip ?? '')
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, '');
	if (!clean) return true;

	const v4 = parseIpv4(clean);
	if (v4) return isPrivateIpv4Octets(v4[0], v4[1], v4[2]);

	if (!net.isIPv6(clean)) return true;
	const g = expandIpv6(clean);
	if (!g) return true;

	const [g0, g1, g2, g3, g4, g5, g6, g7] = g;
	const allZeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
	if (allZeroPrefix && g5 === 0) return true; // ::, ::1, ::/96
	if (allZeroPrefix && g5 === 0xffff) {
		return isPrivateIpv4Octets(g6 >> 8, g6 & 0xff, g7 >> 8); // ::ffff:0:0/96 (dotted & hex)
	}
	if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return true;
	if (g0 === 0x0064 && g1 === 0xff9b && (g2 === 0 || g2 === 1)) return true; // NAT64
	if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // discard-only
	if (g0 === 0x2001 && g1 === 0x0000) return true; // Teredo
	if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation
	if (g0 === 0x2002) {
		return isPrivateIpv4Octets(g1 >> 8, g1 & 0xff, g2 >> 8); // 6to4
	}
	if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7
	if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10
	if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8

	return false;
}

function isBlockedHostname(hostname) {
	const h = hostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, '')
		.replace(/\.+$/, '');
	if (!h) return true;
	if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
	if (net.isIP(h) !== 0 && isPrivateIp(h)) return true;
	return false;
}

function hasControlOrBackslash(value) {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f || code === 0x5c) return true;
	}
	return false;
}

/** Reject raw dot-segments, encoded slashes/dots, backslashes, or control chars before and after URL parsing. */
function hasTraversalOrBadChars(value) {
	if (hasControlOrBackslash(value)) return true;
	const [pathOnly] = value.split('?');
	if (/(^|\/)\.\.?(\/|$)/.test(pathOnly)) return true;
	let decoded;
	try {
		decoded = decodeURIComponent(pathOnly);
	} catch {
		return true;
	}
	if (hasControlOrBackslash(decoded)) return true;
	if (/(^|\/)\.\.?(\/|$)/.test(decoded)) return true;
	return false;
}

/** Parse comma-separated server-configured allowed origins (e.g. "https://audio.example.org"). */
export function parseAllowedOrigins(raw) {
	const entries = new Map();
	for (const part of String(raw ?? '').split(',')) {
		const trimmed = part.trim();
		if (!trimmed) continue;
		let u;
		try {
			u = new URL(trimmed);
		} catch {
			continue;
		}
		if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
		if (u.username || u.password || u.search || u.hash) continue;
		const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
		if (!Number.isInteger(port) || port < 1 || port > 65535 || BLOCKED_PORTS.has(port)) continue;
		const basePath = u.pathname.replace(/\/+$/, '');
		if (basePath && hasTraversalOrBadChars(basePath)) continue;
		entries.set(u.origin, {
			protocol: u.protocol,
			hostname: u.hostname,
			host: u.host,
			port,
			origin: u.origin,
			basePath
		});
	}
	return entries;
}

/** Parses `/_abs/<encoded-base-url>/<rest>` and validates protocol, target host, and ABS route whitelist. */
export function parseProxyRequest(rawUrl) {
	if (!rawUrl || !rawUrl.startsWith('/_abs/')) return null;
	const withoutPrefix = rawUrl.slice('/_abs/'.length);
	const slashIdx = withoutPrefix.indexOf('/');
	const encodedBase = slashIdx >= 0 ? withoutPrefix.slice(0, slashIdx) : withoutPrefix;
	const restPath = slashIdx >= 0 ? withoutPrefix.slice(slashIdx) : '/';

	if (hasTraversalOrBadChars(restPath)) return null;
	if (!ALLOWED_PATH.test(restPath)) return null;

	let baseStr;
	try {
		baseStr = decodeURIComponent(encodedBase);
	} catch {
		return null;
	}
	if (hasTraversalOrBadChars(baseStr)) return null;

	let base;
	try {
		base = new URL(baseStr);
	} catch {
		return null;
	}

	if (base.protocol !== 'http:' && base.protocol !== 'https:') return null;
	if (base.username || base.password) return null;
	if (base.search || base.hash) return null;
	if (hasTraversalOrBadChars(base.pathname)) return null;

	const port = base.port ? Number(base.port) : base.protocol === 'https:' ? 443 : 80;
	if (!Number.isInteger(port) || port < 1 || port > 65535 || BLOCKED_PORTS.has(port)) return null;

	const basePath = base.pathname.replace(/\/+$/, '');
	let targetUrl;
	try {
		targetUrl = new URL(`${basePath}${restPath}`, base.origin);
	} catch {
		return null;
	}

	if (targetUrl.origin !== base.origin) return null;
	if (basePath && !targetUrl.pathname.startsWith(`${basePath}/`)) return null;
	const normalizedRest = `${targetUrl.pathname.slice(basePath.length)}${targetUrl.search}`;
	if (!ALLOWED_PATH.test(normalizedRest)) return null;

	return { origin: base.origin, basePath, targetUrl, restPath: normalizedRest };
}

/** Match parsed request against the server-configured allowlist and return a server-owned target descriptor. */
function resolveAllowedTarget(rawUrl, allowlist) {
	const parsed = parseProxyRequest(rawUrl);
	if (!parsed) return { error: 404, message: 'Not found' };
	const allowed = allowlist.get(parsed.origin);
	if (!allowed) {
		return { error: 403, message: 'Origin is not in ABS_PROXY_ALLOWED_ORIGINS' };
	}
	if (allowed.basePath && parsed.basePath !== allowed.basePath) {
		return { error: 403, message: 'Path is not allowed for this origin' };
	}
	return {
		allowed,
		path: `${allowed.basePath}${parsed.restPath}`,
		restPath: parsed.restPath
	};
}

/** Custom DNS lookup that blocks private/internal IPs before TCP connection (prevents SSRF & DNS rebinding). */
function safeLookup(hostname, options, callback) {
	const cb = typeof options === 'function' ? options : callback;
	const opts = typeof options === 'object' && options !== null ? options : {};

	if (!ALLOW_PRIVATE && isBlockedHostname(hostname)) {
		return cb(new Error('Blocked private hostname'));
	}

	dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
		if (err) return cb(err);
		const list = Array.isArray(addresses)
			? addresses
			: [{ address: addresses, family: net.isIP(addresses) }];
		if (!list.length) return cb(new Error('No DNS records found'));
		if (!ALLOW_PRIVATE) {
			for (const entry of list) {
				if (isPrivateIp(entry.address)) {
					return cb(new Error(`Blocked private IP address: ${entry.address}`));
				}
			}
		}
		if (opts.all) return cb(null, list);
		return cb(null, list[0].address, list[0].family);
	});
}

function makeRateLimiter() {
	const hits = new Map();
	return (key) => {
		const now = Date.now();
		if (hits.size > 5000) {
			for (const [k, v] of hits) if (now - v.start > RATE_LIMIT_WINDOW_MS) hits.delete(k);
		}
		let entry = hits.get(key);
		if (!entry || now - entry.start > RATE_LIMIT_WINDOW_MS) {
			entry = { start: now, count: 0 };
			hits.set(key, entry);
		}
		entry.count += 1;
		return entry.count <= RATE_LIMIT_MAX;
	};
}

function sendJson(res, status, payload) {
	res.writeHead(status, {
		'Content-Type': 'application/json',
		'Cache-Control': 'no-store',
		'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
		'X-Content-Type-Options': 'nosniff'
	});
	res.end(JSON.stringify(payload));
}

function safeHandshakeHeader(name, value) {
	return !/[\r\n]/.test(name) && !/[\r\n]/.test(value);
}

export function createProxyServer({
	allowPrivate = ALLOW_PRIVATE,
	enabled = ENABLED,
	allowedOrigins = RAW_ALLOWED_ORIGINS
} = {}) {
	const allowlist =
		allowedOrigins instanceof Map ? allowedOrigins : parseAllowedOrigins(allowedOrigins);
	const allowRequest = makeRateLimiter();

	const server = http.createServer((req, res) => {
		if (req.url === '/_health') {
			return sendJson(res, 200, { ok: true, enabled, allowedOrigins: allowlist.size });
		}
		if (!enabled) {
			return sendJson(res, 404, { error: 'Dynamic proxy is disabled' });
		}
		const clientKey = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? 'local')
			.split(',')[0]
			.trim();
		if (!allowRequest(clientKey)) {
			return sendJson(res, 429, { error: 'Too many requests' });
		}

		const resolved = resolveAllowedTarget(req.url ?? '', allowlist);
		if ('error' in resolved) {
			return sendJson(res, resolved.error, { error: resolved.message });
		}

		const { allowed, path: upstreamPath, restPath } = resolved;
		// Check IP literals and blocked hostnames BEFORE calling transport.request because Node skips `lookup` for IP literals.
		if (!allowPrivate && isBlockedHostname(allowed.hostname)) {
			return sendJson(res, 403, { error: 'Target address is not allowed' });
		}

		const contentLen = Number(req.headers['content-length'] ?? 0);
		if (Number.isFinite(contentLen) && contentLen > MAX_BODY_BYTES) {
			return sendJson(res, 413, { error: 'Request body too large' });
		}

		const transport = allowed.protocol === 'https:' ? https : http;
		const headers = { host: allowed.host };
		for (const h of REQ_HEADERS) {
			const val = req.headers[h];
			if (val !== undefined) headers[h] = val;
		}

		const upstreamReq = transport.request(
			{
				protocol: allowed.protocol,
				hostname: allowed.hostname,
				port: allowed.port,
				path: upstreamPath,
				method: req.method,
				headers,
				lookup: allowPrivate ? undefined : safeLookup,
				timeout: 30_000
			},
			(upstreamRes) => {
				const outHeaders = {
					'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
					'x-content-type-options': 'nosniff'
				};
				for (const h of RES_HEADERS) {
					const val = upstreamRes.headers[h];
					if (val !== undefined) outHeaders[h] = val;
				}
				const ct = String(outHeaders['content-type'] ?? '');
				if (DANGEROUS_CONTENT_TYPES.test(ct)) {
					// Never serve active HTML/SVG from an external server on KoalaShelf's origin.
					outHeaders['content-type'] = 'text/plain; charset=utf-8';
					outHeaders['content-disposition'] = 'attachment';
				}
				const isImage =
					(req.method === 'GET' || req.method === 'HEAD') &&
					IMAGE_PATH.test(restPath) &&
					!DANGEROUS_CONTENT_TYPES.test(ct);
				outHeaders['cache-control'] = isImage
					? upstreamRes.headers['cache-control'] || 'public, max-age=3600'
					: 'no-store';
				res.writeHead(upstreamRes.statusCode || 502, outHeaders);
				upstreamRes.pipe(res);
			}
		);

		upstreamReq.on('timeout', () => {
			upstreamReq.destroy(new Error('Upstream timeout'));
		});

		upstreamReq.on('error', (err) => {
			if (res.headersSent) {
				res.destroy();
				return;
			}
			const isBlocked = /Blocked private/.test(err.message);
			return sendJson(res, isBlocked ? 403 : 502, {
				error: isBlocked ? 'Target address is not allowed' : 'Upstream server unreachable'
			});
		});

		let received = 0;
		req.on('data', (chunk) => {
			received += chunk.length;
			if (received > MAX_BODY_BYTES) {
				upstreamReq.destroy(new Error('Payload too large'));
				if (!res.headersSent) sendJson(res, 413, { error: 'Request body too large' });
				req.destroy();
			}
		});
		req.on('error', () => upstreamReq.destroy());
		req.pipe(upstreamReq);
	});

	server.on('upgrade', (req, clientSocket, head) => {
		if (!enabled) {
			clientSocket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
			return;
		}
		const resolved = resolveAllowedTarget(req.url ?? '', allowlist);
		if ('error' in resolved || !resolved.restPath.startsWith('/socket.io/')) {
			const status = 'error' in resolved ? resolved.error : 404;
			clientSocket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\n\r\n`);
			return;
		}

		const { allowed, path: upstreamPath } = resolved;
		if (!allowPrivate && isBlockedHostname(allowed.hostname)) {
			clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
			return;
		}

		const transport = allowed.protocol === 'https:' ? https : http;
		const headers = {
			host: allowed.host,
			connection: 'Upgrade',
			upgrade: req.headers['upgrade'] || 'websocket'
		};
		for (const h of [
			'sec-websocket-key',
			'sec-websocket-version',
			'sec-websocket-extensions',
			'sec-websocket-protocol',
			'user-agent'
		]) {
			if (req.headers[h]) headers[h] = req.headers[h];
		}

		const upstreamReq = transport.request({
			protocol: allowed.protocol,
			hostname: allowed.hostname,
			port: allowed.port,
			path: upstreamPath,
			method: 'GET',
			headers,
			lookup: allowPrivate ? undefined : safeLookup,
			timeout: 15_000
		});

		upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
			let handshake = `HTTP/1.1 ${upstreamRes.statusCode || 101} ${upstreamRes.statusMessage || 'Switching Protocols'}\r\n`;
			for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
				const k = upstreamRes.rawHeaders[i];
				const v = upstreamRes.rawHeaders[i + 1];
				if (k.toLowerCase() === 'set-cookie') continue;
				if (!safeHandshakeHeader(k, v)) continue;
				handshake += `${k}: ${v}\r\n`;
			}
			handshake += '\r\n';
			clientSocket.write(handshake);
			if (upstreamHead?.length) clientSocket.write(upstreamHead);
			if (head?.length) upstreamSocket.write(head);
			upstreamSocket.pipe(clientSocket);
			clientSocket.pipe(upstreamSocket);
			const teardown = () => {
				upstreamSocket.destroy();
				clientSocket.destroy();
			};
			upstreamSocket.on('error', teardown);
			upstreamSocket.on('close', teardown);
			clientSocket.on('error', teardown);
			clientSocket.on('close', teardown);
		});

		upstreamReq.on('response', (upstreamRes) => {
			const code = upstreamRes.statusCode || 502;
			clientSocket.end(`HTTP/1.1 ${code} Bad Gateway\r\nConnection: close\r\n\r\n`);
		});
		upstreamReq.on('timeout', () => {
			upstreamReq.destroy();
			clientSocket.end('HTTP/1.1 504 Gateway Timeout\r\nConnection: close\r\n\r\n');
		});
		upstreamReq.on('error', (err) => {
			const status = /Blocked private/.test(err.message) ? 403 : 502;
			clientSocket.end(`HTTP/1.1 ${status} Error\r\nConnection: close\r\n\r\n`);
		});
		clientSocket.on('error', () => upstreamReq.destroy());
		upstreamReq.end();
	});

	return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const srv = createProxyServer();
	srv.listen(PORT, HOST, () => {
		console.log(
			`KoalaShelf dynamic ABS proxy listening on http://${HOST}:${PORT} (enabled=${ENABLED}, allowedOrigins=${parseAllowedOrigins(RAW_ALLOWED_ORIGINS).size})`
		);
	});
}
