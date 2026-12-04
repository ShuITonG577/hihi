const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const css = readFileSync(path.join(__dirname, '../../assets/app.css'), 'utf8');

function palette(block) {
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map(match => [match[1], match[2]]));
}

function luminance(color) {
  const channels = [1,3,5].map(offset => parseInt(color.slice(offset, offset + 2), 16) / 255);
  const [r,g,b] = channels.map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  return .2126*r + .7152*g + .0722*b;
}

function contrast(foreground, background) {
  const lights = [luminance(foreground), luminance(background)].sort((a,b) => b-a);
  return (lights[0] + .05) / (lights[1] + .05);
}

test('all eight core text combinations meet WCAG 2.1 AA in both themes', t => {
  const groups = [
    ['ink', ['bg','paper','paper-2','paper-3']],
    ['ink-2', ['bg','paper','paper-2','paper-3','accent-soft']],
    ['muted', ['bg','paper','paper-2','paper-3','sidebar','accent-soft']],
    ['accent', ['bg','paper','paper-2','paper-3']],
    ['accent-deep', ['bg','paper','paper-2','paper-3','accent-soft']],
    ['amber', ['bg','paper','paper-2','paper-3']],
    ['accent-ink', ['accent-soft']],
    ['on-accent', ['accent','accent-deep']],
  ];
  for (const [theme, expression] of [
    ['light', /:root\s*\{([^}]+)\}/], ['dark', /\[data-theme="dark"\]\s*\{([^}]+)\}/],
  ]) {
    const colors = palette(css.match(expression)[1]);
    let minimum = Infinity;
    for (const [foreground, backgrounds] of groups) {
      for (const background of backgrounds) {
        assert.ok(colors[foreground] && colors[background], theme + ' palette tokens');
        const ratio = contrast(colors[foreground], colors[background]);
        minimum = Math.min(minimum, ratio);
        assert.ok(ratio >= 4.5, `${theme} ${foreground}/${background}: ${ratio.toFixed(2)}`);
      }
    }
    t.diagnostic(`${theme} worst core contrast ${minimum.toFixed(2)}:1`);
  }
});

test('every event palette meets AA and CSS ships compatible viewport and color values', () => {
  let variants = 0;
  for (const block of css.matchAll(/\.color-(?:coral|sage|sky|amber|violet)\s*\{([^}]+)\}/g)) {
    const event = palette(block[1]);
    assert.ok(contrast(event['ev-ink'], event['ev-bg']) >= 4.5, JSON.stringify(event));
    variants++;
  }
  assert.equal(variants, 10);
  assert.doesNotMatch(css, /\bcolor-mix\(/);
  assert.doesNotMatch(css, /font-size:\s*([0-9](?:\.\d+)?)px\b/);
  for (const match of css.matchAll(/([\w-]+): ([^;{}]*dvh[^;{}]*);/g)) {
    assert.ok(css.slice(0, match.index).trimEnd().endsWith(match[1] + ': ' + match[2].replace('dvh','vh') + ';'));
  }
});
