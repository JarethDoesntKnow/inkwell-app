import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const { downloadURL, isNewerVersion, parseRelease, shouldCheck, shouldNotify } =
  createRequire(import.meta.url)('../updates.cjs');

const releases = 'https://github.com/JarethDoesntKnow/inkwell-app/releases';
const day = 24 * 60 * 60 * 1000;

describe('desktop updates', () => {
  it.each([
    ['0.1.10', '0.1.2', true],
    ['0.1.2', '0.1.2', false],
    ['0.1.1', '0.1.2', false],
    ['0.1.2+rebuild', '0.1.2', false],
    ['0.1.2', '0.1.2-rc.1', true],
  ])('compares %s with %s', (candidate, current, expected) => {
    expect(isNewerVersion(candidate, current)).toBe(expected);
  });

  it('parses a release tag and its download URL', () => {
    const url = releases + '/tag/v0.1.3';
    expect(parseRelease({ tag_name: 'v0.1.3', html_url: url })).toEqual({ version: '0.1.3', url });
  });

  it.each([
    { tag_name: 'v0.1.3', prerelease: true },
    { tag_name: 'v0.1.3-rc.1' },
    { tag_name: 'v0.1.3', draft: true },
    { tag_name: 'nightly' },
    { tag_name: 'vv0.1.3' },
    { tag_name: 'v0.01.3' },
  ])('ignores %j', (payload) => {
    expect(parseRelease(payload)).toBeNull();
  });

  it('honors a skipped version while allowing a newer one', () => {
    expect(shouldNotify(parseRelease({ tag_name: 'v0.1.3' }), '0.1.2')).toBe(true);
    expect(shouldNotify(parseRelease({ tag_name: 'v0.1.3' }), '0.1.2', ['0.1.3'])).toBe(false);
    expect(shouldNotify(parseRelease({ tag_name: 'v0.1.4' }), '0.1.2', ['0.1.3'])).toBe(true);
  });

  it('throttles automatic checks for 24 hours', () => {
    expect(shouldCheck({}, 100)).toBe(true);
    expect(shouldCheck({ lastCheck: 100 }, 100 + day - 1)).toBe(false);
    expect(shouldCheck({ lastCheck: 100 }, 100 + day)).toBe(true);
    expect(shouldCheck({ lastCheck: 100 }, 101, true)).toBe(true);
  });

  it('keeps manual checks available when automatic checking is disabled', () => {
    expect(shouldCheck({ automatic: false }, day)).toBe(false);
    expect(shouldCheck({ automatic: false }, day, true)).toBe(true);
  });

  it.each([
    undefined,
    'https://github.com.example.com/JarethDoesntKnow/inkwell-app/releases/tag/v0.1.3',
    'http://github.com/JarethDoesntKnow/inkwell-app/releases/tag/v0.1.3',
    'https://github.com/another/repo/releases/tag/v0.1.3',
    releases + '-fake/tag/v0.1.3',
    releases + '/%2e%2e/issues',
  ])('uses the fixed releases page for %s', (url) => {
    expect(downloadURL(url)).toBe(releases);
  });
});
