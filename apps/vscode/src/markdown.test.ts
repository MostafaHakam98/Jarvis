import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from './markdown.js';

test('agent replies render safely: HTML is escaped, only http(s) links survive', () => {
  assert.equal(renderMarkdown('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
  assert.equal(renderMarkdown('[a](javascript:alert(1))'), '<p>[a](javascript:alert(1))</p>');
  assert.equal(renderMarkdown('[docs](https://x.dev)'), '<p><a href="https://x.dev">docs</a></p>');
});

test('links to local files render as file links, with paths left intact', () => {
  const archive = '/home/me/engineering-productivity/.tmp/releases/engineering-productivity-1.1.0.tar.gz';
  assert.equal(renderMarkdown(`[Shareable kit archive](${archive})`), `<p><a href="#" class="fileLink" data-file="${archive}" title="${archive}">Shareable kit archive</a></p>`);
  assert.match(renderMarkdown('[fix](src/auth_flow_v2.ts:42)'), /data-file="src\/auth_flow_v2.ts:42"/, 'underscores in a path are not emphasis');
  assert.match(renderMarkdown('[home](~/notes/a.md) [up](../b.md) [url](file:///tmp/c.txt) [win](C:\\work\\d.ts)'), /data-file="~\/notes\/a.md".*data-file="..\/b.md".*data-file="file:\/\/\/tmp\/c.txt".*data-file="C:\\work\\d.ts"/);
  assert.match(renderMarkdown('[notes](<docs/release notes.md>) and [t](a.md "Title")'), /data-file="docs\/release notes.md".*data-file="a.md"/);
  assert.match(renderMarkdown('[**bold** label](README.md)'), /><strong>bold<\/strong> label<\/a>/);
  // Escaped before matching: a quote cannot leave the attribute.
  assert.match(renderMarkdown('[x](a"onmouseover="alert.md)'), /data-file="a&quot;onmouseover=&quot;alert.md"/);
  for (const unsafe of ['[a](vscode://x)', '[a](command:workbench.action.quit)', '[a](data:text/html,x)', '[a](#section)'])
    assert.doesNotMatch(renderMarkdown(unsafe), /<a /, unsafe);
});

test('code, lists, headings and emphasis render', () => {
  assert.equal(renderMarkdown('```ts\nconst a = 1 < 2;\n```'), '<pre class="code" data-lang="ts"><code>const a = 1 &lt; 2;</code></pre>');
  assert.equal(renderMarkdown('- one `x`\n- **two**'), '<ul><li>one <code>x</code></li><li><strong>two</strong></li></ul>');
  assert.equal(renderMarkdown('1. a\n2. b'), '<ol><li>a</li><li>b</li></ol>');
  assert.equal(renderMarkdown('## Title'), '<h4>Title</h4>');
  assert.equal(renderMarkdown('use `**not bold**` here'), '<p>use <code>**not bold**</code> here</p>');
});

test('tables render as tables, and lines without a separator stay as written', () => {
  assert.equal(renderMarkdown('| Release | Value |\n|---|--:|\n| 1 | `a\\|b` |'),
    '<div class="tableWrap"><table><thead><tr><th>Release</th><th class="right">Value</th></tr></thead><tbody><tr><td>1</td><td class="right"><code>a|b</code></td></tr></tbody></table></div>');
  assert.equal(renderMarkdown('| a |\n| b |'), '<pre class="table">| a |\n| b |</pre>');
});

test('multi-line quotes keep paragraphs, lists and escaping inside one readable block', () => {
  assert.equal(renderMarkdown('> Dear Professor,\n>\n> First line\n> second line\n>\n> - **Done**\n> - <unsafe>\n\nAfter'),
    '<blockquote><p>Dear Professor,</p><p>First line<br>second line</p><ul><li><strong>Done</strong></li><li>&lt;unsafe&gt;</li></ul></blockquote><p>After</p>');
  assert.equal(renderMarkdown('> 2. Next step\n>\n> Details'), '<blockquote><ol start="2"><li>Next step</li></ol><p>Details</p></blockquote>');
});

test('named README instructions remain clickable with an absolute path and a line suffix', () => {
  const path = '/home/developer/Personal/Bespoke/workbench/README.md:156';
  const html = renderMarkdown(`No new credentials are required. [Upgrade and test instructions](${path}).`);
  assert.match(html, /<a href="#" class="fileLink"/);
  assert.ok(html.includes(`data-file="${path}"`));
  assert.ok(html.includes('>Upgrade and test instructions</a>.'));
});
