import { describe, expect, it } from 'vitest';
import { GHOST_RESTING_MESSAGE } from '../../src/llm';
import { pointsToGallery } from '../../src/ui/alert';

describe('pointsToGallery', () => {
  it('is true for the ghost-resting message and for cap messages that mention the gallery', () => {
    expect(pointsToGallery(GHOST_RESTING_MESSAGE)).toBe(true);
    expect(pointsToGallery("You have used today's live generations. The gallery below works without a daily limit.")).toBe(true);
  });

  it('is false for other messages and for no message', () => {
    expect(pointsToGallery('Request failed')).toBe(false);
    expect(pointsToGallery('')).toBe(false);
    expect(pointsToGallery(null)).toBe(false);
  });
});
