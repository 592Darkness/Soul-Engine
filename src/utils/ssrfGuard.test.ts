import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeOutgoingHeaders, validateExternalHttpUrl } from './ssrfGuard.ts';

test('validateExternalHttpUrl accepts public HTTP/HTTPS URLs', () => {
  const httpsUrl = validateExternalHttpUrl('https://calendar.example.com/feed.ics');
  assert.equal(httpsUrl.hostname, 'calendar.example.com');

  const httpUrl = validateExternalHttpUrl('http://api.github.com/users/octocat');
  assert.equal(httpUrl.protocol, 'http:');
});

test('validateExternalHttpUrl blocks private IPs, metadata, loopback, and bad protocols', () => {
  const blocked = [
    'http://localhost:3000/test',
    'http://127.0.0.1/secret',
    'http://[::1]:8080/',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/internal',
    'http://172.16.4.12/admin',
    'http://192.168.1.1/router',
    'http://100.64.0.1/cgnat',
    'http://0.0.0.0:9000',
    'http://2130706433/',
    'http://service.internal/data',
    'http://printer.local/cal.ics',
    'file:///etc/passwd',
    'https://user:pass@example.com/',
  ];

  for (const url of blocked) {
    assert.throws(() => validateExternalHttpUrl(url), `Expected SSRF block for ${url}`);
  }
});

test('sanitizeOutgoingHeaders strips forbidden headers and rejects CRLF injection', () => {
  const cleaned = sanitizeOutgoingHeaders({
    Authorization: 'Bearer secret-token',
    Host: 'evil.com',
    Cookie: 'session=abc',
    'X-Custom': 'val-1',
  });
  assert.deepEqual(cleaned, {
    Authorization: 'Bearer secret-token',
    'X-Custom': 'val-1',
  });

  assert.throws(() =>
    sanitizeOutgoingHeaders({
      Authorization: 'Bearer token\r\nX-Injected: yes',
    })
  );
});
