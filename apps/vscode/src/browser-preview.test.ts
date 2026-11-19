import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewUrl, BrowserPreview } from './browser-preview.js';
test('preview accepts only explicit loopback web URLs without embedded credentials', () => {
  for(const value of ['http://localhost:3000/app','http://127.0.0.1:8080','https://[::1]:4000'])assert.ok(previewUrl(value));
  for(const value of ['https://example.com','http://localhost.evil.test','file:///etc/passwd','javascript:alert(1)','http://user:secret@localhost:3000','http://0.0.0.0:3000'])
    assert.throws(()=>previewUrl(value),/loopback|Invalid URL/);
});
test('remote preview refuses before launching or capturing', async () => {
  const captures:unknown[]=[];const browser=new BrowserPreview({remote:true,capture:data=>captures.push(data),changed(){}});
  await assert.rejects(browser.open('http://localhost:3000'),/local graphical host/);
  assert.deepEqual(captures,[]);await browser.close();
});
