import { describe, expect, it } from 'vitest';
import { captionLines, pauseAfter, wordsStarted } from '../src/web/voice';

const words = (s: string) => s.split(/\s+/).filter(Boolean);

describe('captions', () => {
  it('breaks a reply into short lines at punctuation', () => {
    const w = words("It was all at once, from nothing to the worst headache of my life. I couldn't stand up.");
    const lines = captionLines(w).map((l) => w.slice(l.from, l.to).join(' '));
    expect(lines).toEqual(['It was all at once,', 'from nothing to the worst headache of my life.', "I couldn't stand up."]);
    for (const l of lines) expect(l.split(' ').length).toBeLessThanOrEqual(9);
  });

  it('counts a breath after full stops and commas', () => {
    expect(pauseAfter('life.')).toBeGreaterThan(pauseAfter('once,'));
    expect(pauseAfter('once,')).toBeGreaterThan(0);
    expect(pauseAfter('nothing')).toBe(0);
  });

  it('starts a word only once the voice has reached it, pauses included', () => {
    const w = words('Hm. Well, it hurts.');
    // At 2.5 words a second: "Hm." starts at 0 s, "Well," after 0.4 + 0.38 s, "it" after a further 0.4 + 0.16 s.
    expect(wordsStarted(w, -0.1, 2.5)).toBe(0);
    expect(wordsStarted(w, 0, 2.5)).toBe(1);
    expect(wordsStarted(w, 0.7, 2.5)).toBe(1);
    expect(wordsStarted(w, 0.8, 2.5)).toBe(2);
    expect(wordsStarted(w, 1.3, 2.5)).toBe(2);
    expect(wordsStarted(w, 1.4, 2.5)).toBe(3);
    expect(wordsStarted(w, 60, 2.5)).toBe(4);
  });
});
