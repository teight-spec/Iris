import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';

const uiDir = new URL('../ui/', import.meta.url);
const readUi = name => readFileSync(new URL(name, uiDir), 'utf8');

test('focus-visible uses theme focus-ring token and palette search preserves visible focus ring', () => {
  const style = readUi('style.css');
  const tokens = readUi('design-system/tokens.css');
  const brand = readUi('design-system/brand.css');
  const flagship = readUi('editorial-studio.css');

  assert.match(style, /:focus-visible\s*\{[^}]*var\(--(?:focus-ring|accent)\)/);
  assert.doesNotMatch(style, /:focus-visible\s*\{[^}]*#4168d5/i);
  assert.match(tokens, /--focus-ring:\s*[^;]*var\(--accent-ring\)/);
  assert.match(brand, /--accent-ring:/);
  assert.match(flagship, /\.palette-search:focus-within\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
});

test('prefers-reduced-motion is consolidated in one stylesheet and disables motion with none', () => {
  const cssFiles = readdirSync(uiDir).filter(name => name.endsWith('.css'));
  const matches = [];
  for (const name of cssFiles) {
    const content = readUi(name);
    if (content.includes('prefers-reduced-motion')) {
      matches.push({name, content});
    }
  }
  assert.equal(matches.length, 1, `expected 1 stylesheet with prefers-reduced-motion, found ${matches.map(m => m.name).join(', ')}`);
  assert.equal(matches[0].name, 'style.css');
  assert.match(matches[0].content, /animation:\s*none\s*!important/);
  assert.match(matches[0].content, /transition:\s*none\s*!important/);
  assert.match(matches[0].content, /scroll-behavior:\s*auto\s*!important/);
});

test('Icon defines an explicit search glyph', () => {
  const components = readUi('components.tsx');
  assert.match(components, /\bsearch\s*:\s*\(/);
  assert.match(components, /<circle\s+cx="11"\s+cy="11"\s+r="7"/);
});

test('dark-theme-sensitive stylesheets avoid hardcoded light backgrounds', () => {
  const files = [
    'artifact-library.css',
    'first-document.css',
    'role-return.css',
    'work.css',
    'context-handoff.css',
    'compose.css',
  ];
  const forbidden = /background(?:-color)?:\s*(?:#fff(?:fff|dfa)?|#f5f6fa|#f4f6f9|#f1f2f8|#f2ecf1)\b/i;
  for (const name of files) {
    const content = readUi(name);
    assert.doesNotMatch(content, forbidden, `${name} still contains a hardcoded light background`);
  }
});

test('settings tab selection uses aria-selected rather than legacy aria-current', () => {
  const style = readUi('style.css');
  const flagship = readUi('editorial-studio.css');
  assert.match(style, /\[aria-selected="true"\]/);
  assert.doesNotMatch(style, /aria-current/);
  assert.doesNotMatch(flagship, /aria-current/);
});

test('main entry lazy-loads modals, splits room templates, and keeps consistent copy/ARIA', () => {
  const main = readUi('main.tsx');
  const palette = readUi('command-palette.tsx');
  const markdown = readUi('markdown.tsx');

  assert.match(main, /from '\.\/room-templates'/);
  assert.doesNotMatch(main, /from '\.\/poster-export'/);
  assert.match(main, /const PosterExportDialog = lazy\(/);
  assert.match(main, /const Settings = lazy\(/);
  assert.match(main, /const CommandPalette = lazy\(/);
  assert.match(main, /<Suspense\b/);
  assert.doesNotMatch(main, /· R8/);
  assert.match(main, /<kbd>⌘K<\/kbd>/);
  assert.match(main, /<kbd>⌘,<\/kbd>/);
  assert.doesNotMatch(main, /<kbd>⌘ ,<\/kbd>/);
  assert.match(palette, /aria-expanded=\{filtered\.length > 0\}/);
  assert.match(markdown, /React\.memo\(/);
});

test('mobile touch target rules keep primary controls at least 44px tall', () => {
  const style = readUi('style.css');
  assert.match(style, /@media\s*\(max-width:\s*760px\)[\s\S]*min-height:\s*44px/);
});

test('approval progressive disclosure, modular workspaces, and self-explanatory disconnected copy stay wired', () => {
  const main = readUi('main.tsx');
  const approval = readUi('approval-card.tsx');
  const rooms = readUi('rooms-workspace.tsx');
  const artifactDialog = readUi('artifact-review-dialog.tsx');

  assert.match(main, /草稿自动保存在本机，未连接时不会外发/);
  assert.match(main, /配置模型连接/);
  assert.match(approval, /APPROVAL_RENDERERS/);
  assert.match(approval, /共享范围：/);
  assert.match(approval, /展开完整附件全文/);
  assert.match(rooms, /前往连接页绑定模型/);
  assert.match(artifactDialog, /export function ArtifactReviewDialog\(/);
});
