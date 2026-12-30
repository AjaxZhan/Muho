import { beforeEach, describe, expect, test } from 'bun:test';
import {
  buildMissionTemplateArtSrc,
  isMissionTemplateArtReady,
  markMissionTemplateArtReady,
  MISSION_TEMPLATE_ART_HEIGHT,
  MISSION_TEMPLATE_ART_RETRY_DELAYS_MS,
  MISSION_TEMPLATE_ART_URL,
  MISSION_TEMPLATE_ART_WIDTH,
  preloadMissionTemplateArt,
  resetMissionTemplateArtReady,
  scheduleMissionTemplateArtWarmup,
} from './missionTemplateArt';

describe('missionTemplateArt helper', () => {
  beforeEach(() => {
    resetMissionTemplateArtReady();
  });

  test('exposes intrinsic sprite dimensions and hashed/bundled asset URL', () => {
    expect(MISSION_TEMPLATE_ART_WIDTH).toBe(1774);
    expect(MISSION_TEMPLATE_ART_HEIGHT).toBe(887);
    expect(MISSION_TEMPLATE_ART_URL).toContain('mission-templates.webp');
    expect(MISSION_TEMPLATE_ART_RETRY_DELAYS_MS.length).toBeGreaterThanOrEqual(3);
  });

  test('builds cache-stable base URL on attempt 0 and distinct retry URLs on retry', () => {
    expect(buildMissionTemplateArtSrc(0, '/assets/mission-templates-abc.webp')).toBe(
      '/assets/mission-templates-abc.webp',
    );
    expect(buildMissionTemplateArtSrc(1, '/assets/mission-templates-abc.webp')).toBe(
      '/assets/mission-templates-abc.webp?retry=1',
    );
    expect(buildMissionTemplateArtSrc(2, '/assets/mission-templates-abc.webp?v=1')).toBe(
      '/assets/mission-templates-abc.webp?v=1&retry=2',
    );
  });

  test('tracks ready state and remembers a recovered URL until reset', () => {
    expect(isMissionTemplateArtReady()).toBe(false);
    expect(buildMissionTemplateArtSrc(0)).toBe(MISSION_TEMPLATE_ART_URL);

    markMissionTemplateArtReady(`${MISSION_TEMPLATE_ART_URL}?retry=1`);
    expect(isMissionTemplateArtReady()).toBe(true);
    expect(buildMissionTemplateArtSrc(0)).toBe(`${MISSION_TEMPLATE_ART_URL}?retry=1`);
    expect(buildMissionTemplateArtSrc(2)).toBe(`${MISSION_TEMPLATE_ART_URL}?retry=2`);

    resetMissionTemplateArtReady();
    expect(isMissionTemplateArtReady()).toBe(false);
    expect(buildMissionTemplateArtSrc(0)).toBe(MISSION_TEMPLATE_ART_URL);
  });

  test('preload and warmup safely no-op in non-browser SSR environment', async () => {
    expect(await preloadMissionTemplateArt()).toBe(false);
    const cancel = scheduleMissionTemplateArtWarmup();
    expect(typeof cancel).toBe('function');
    cancel();
  });
});
