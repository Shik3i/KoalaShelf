import { describe, it, expect } from 'vitest';
import {
	createProxyServer,
	isPrivateIp,
	parseAllowedOrigins,
	parseProxyRequest
} from '../../docker/proxy.mjs';

describe('Dynamic Audiobookshelf Proxy', () => {
	it('blocks private, loopback, link-local, hex-mapped IPv6, NAT64, 6to4, and reserved IPs', () => {
		expect(isPrivateIp('127.0.0.1')).toBe(true);
		expect(isPrivateIp('127.255.255.254')).toBe(true);
		expect(isPrivateIp('10.0.0.1')).toBe(true);
		expect(isPrivateIp('172.16.0.1')).toBe(true);
		expect(isPrivateIp('172.31.255.255')).toBe(true);
		expect(isPrivateIp('192.168.1.1')).toBe(true);
		expect(isPrivateIp('169.254.169.254')).toBe(true); // AWS/cloud metadata
		expect(isPrivateIp('100.64.0.1')).toBe(true); // CGNAT
		expect(isPrivateIp('::1')).toBe(true);
		expect(isPrivateIp('fc00::1')).toBe(true);
		expect(isPrivateIp('fd12::1')).toBe(true);
		expect(isPrivateIp('fe80::1')).toBe(true);
		expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true);
		expect(isPrivateIp('::ffff:192.168.1.100')).toBe(true);
		expect(isPrivateIp('::ffff:7f00:1')).toBe(true);
		expect(isPrivateIp('::ffff:a9fe:a9fe')).toBe(true);
		expect(isPrivateIp('::ffff:c0a8:101')).toBe(true);
		expect(isPrivateIp('::7f00:1')).toBe(true);
		expect(isPrivateIp('64:ff9b::127.0.0.1')).toBe(true);
		expect(isPrivateIp('2002:7f00:0001::')).toBe(true);
		expect(isPrivateIp('2001:0000::1')).toBe(true);

		expect(isPrivateIp('1.1.1.1')).toBe(false);
		expect(isPrivateIp('8.8.8.8')).toBe(false);
		expect(isPrivateIp('93.184.216.34')).toBe(false);
		expect(isPrivateIp('2606:4700:4700::1111')).toBe(false);
		expect(isPrivateIp('::ffff:1.1.1.1')).toBe(false);
		expect(isPrivateIp('::ffff:0808:0808')).toBe(false);
	});

	it('validates target URLs, blocks traversal, credentials, query strings in base, and dangerous ports', () => {
		const r1 = parseProxyRequest('/_abs/https%3A%2F%2Faudio.shik3i.net/status');
		expect(r1).not.toBeNull();
		expect(r1?.targetUrl.href).toBe('https://audio.shik3i.net/status');

		const r2 = parseProxyRequest('/_abs/https%3A%2F%2Faudio.shik3i.net/login');
		expect(r2).not.toBeNull();
		expect(r2?.targetUrl.href).toBe('https://audio.shik3i.net/login');

		const r3 = parseProxyRequest(
			'/_abs/https%3A%2F%2Faudio.shik3i.net/api/items/book-123/file/track-1'
		);
		expect(r3).not.toBeNull();
		expect(r3?.targetUrl.href).toBe('https://audio.shik3i.net/api/items/book-123/file/track-1');

		expect(parseProxyRequest('/_abs/ftp%3A%2F%2Fevil.com/status')).toBeNull();
		expect(parseProxyRequest('/_abs/https%3A%2F%2Fevil.com/etc/passwd')).toBeNull();
		expect(parseProxyRequest('/_abs/https%3A%2F%2Fevil.com/admin/secrets')).toBeNull();
		expect(parseProxyRequest('/_abs/https%3A%2F%2Fevil.com/api/../admin/secrets')).toBeNull();
		expect(parseProxyRequest('/_abs/https%3A%2F%2Fevil.com/api/..%2fadmin/secrets')).toBeNull();
		expect(parseProxyRequest('/_abs/https%3A%2F%2Fevil.com/api/%2e%2e/secret')).toBeNull();
		expect(parseProxyRequest('/_abs/https%3A%2F%2Fevil.com%2F..%2F/status')).toBeNull();
		expect(parseProxyRequest('/_abs/https%3A%2F%2Fuser%3Apass%40evil.com/status')).toBeNull();
		expect(parseProxyRequest('/_abs/http%3A%2F%2Fevil.com%3A6379/status')).toBeNull();
		expect(parseProxyRequest('/_abs/not-a-url/status')).toBeNull();
		expect(parseProxyRequest('/status')).toBeNull();
	});

	it('parses ABS_PROXY_ALLOWED_ORIGINS strictly', () => {
		const list = parseAllowedOrigins(
			'https://audio.example.org, http://abs.example.net:13378/sub, ftp://bad.example, https://user:pw@bad.example'
		);
		expect(list.size).toBe(2);
		expect(list.has('https://audio.example.org')).toBe(true);
		expect(list.get('http://abs.example.net:13378')?.basePath).toBe('/sub');
	});

	it('fails closed by default and blocks unlisted origins and IP-literal loopback SSRF', async () => {
		const srv = createProxyServer({
			allowPrivate: false,
			enabled: true,
			allowedOrigins: 'http://127.0.0.1:8080,http://[::ffff:7f00:1]:8080'
		});
		await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
		const addr = srv.address() as { port: number };
		try {
			const health = await fetch(`http://127.0.0.1:${addr.port}/_health`);
			expect(health.status).toBe(200);
			expect(await health.json()).toEqual({ ok: true, enabled: true, allowedOrigins: 2 });

			const unlisted = await fetch(
				`http://127.0.0.1:${addr.port}/_abs/https%3A%2F%2Fevil.example.org/status`
			);
			expect(unlisted.status).toBe(403);
			expect(unlisted.headers.get('content-security-policy')).toContain('sandbox');

			// Even if allowlisted, loopback IP literals remain blocked when allowPrivate=false.
			const ssrf = await fetch(
				`http://127.0.0.1:${addr.port}/_abs/http%3A%2F%2F127.0.0.1%3A8080/status`
			);
			expect(ssrf.status).toBe(403);

			const ssrf6 = await fetch(
				`http://127.0.0.1:${addr.port}/_abs/http%3A%2F%2F%5B%3A%3Affff%3A7f00%3A1%5D%3A8080/status`
			);
			expect(ssrf6.status).toBe(403);
		} finally {
			await new Promise<void>((resolve) => srv.close(() => resolve()));
		}
	});
});
