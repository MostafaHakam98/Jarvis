import { test } from 'node:test';
import assert from 'node:assert/strict';
import { telegramHtml } from './format.js';

test('Telegram formatting escapes raw HTML and only creates supported Markdown tags', () => {
  const [part] = telegramHtml('# Result\n**Passed** with *care* and `a < b`\n[Docs](https://example.com/?a=1&b=2)\n<script>alert("x")</script>\n[bad](javascript:alert)\n/path_with_underscores');
  assert.ok(part);
  assert.match(part.html, /<b>Result<\/b>/); assert.match(part.html, /<b>Passed<\/b> with <i>care<\/i>/);
  assert.match(part.html, /<code>a &lt; b<\/code>/);
  assert.match(part.html, /<a href="https:\/\/example.com\/\?a=1&amp;b=2">Docs<\/a>/);
  assert.match(part.html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.match(part.html, /\[bad\]\(javascript:alert\)/); assert.match(part.html, /\/path_with_underscores/);
  assert.ok(!part.html.includes('<script>'));
});

test('code blocks preserve literal Markdown and reopen safely across chunk boundaries', () => {
  const code = '<script> & **literal** 😀\n'.repeat(400);
  const chunks = telegramHtml('```typescript\n' + code + '```');
  assert.ok(chunks.length > 1);
  assert.equal(chunks.map(part => part.plain).join(''), code.slice(0, -1));
  for (const part of chunks) {
    assert.ok(part.plain.length <= 4096);
    assert.match(part.html, /^<pre><code class="language-typescript">/);
    assert.match(part.html, /<\/code><\/pre>$/);
    assert.ok(!part.html.includes('<b>'));
    assert.ok(!/[\uD800-\uDBFF]$/.test(part.plain));
  }
});

test('hostile and malformed Markdown stays balanced and preserves escaped text through splitting', () => {
  for (const source of ['```evil" onclick="x\n<>&\n```', '```\nunclosed <code>', '**<b>**', '\u0000 <img src=x>', '[x](https://example.com/"onclick="x)', '~~~\n**not bold**\n~~~']) {
    const parts = telegramHtml(source, 8);
    for (const part of parts) {
      assert.ok(part.plain.length <= 8);
      assert.ok(!part.html.includes('<img'));
      const opened = [...part.html.matchAll(/<(b|i|s|code|pre|a|blockquote)(?:\s[^>]*)?>/g)].map(m => m[1]);
      const closed = [...part.html.matchAll(/<\/(b|i|s|code|pre|a|blockquote)>/g)].map(m => m[1]).reverse();
      // A chunk can contain several sibling runs: count each supported tag independently.
      assert.deepEqual(opened.sort(), closed.sort());
    }
  }
  assert.deepEqual(telegramHtml(''), []);
});
