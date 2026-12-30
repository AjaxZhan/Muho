import { describe, expect, test } from 'bun:test';
import { isValidMissionId, suggestMissionId } from './missionId';

describe('suggestMissionId & isValidMissionId', () => {
  test('generates unique valid IDs for pure Chinese names using template prefix', () => {
    expect(suggestMissionId('下一版发布计划', [], 'general')).toBe('mission-1');
    expect(suggestMissionId('下一版发布计划', ['mission-1'], 'general')).toBe('mission-2');
    expect(suggestMissionId('论文修订', [], 'research')).toBe('research-1');
    expect(suggestMissionId('论文修订', ['research-1', 'research-2'], 'research')).toBe('research-3');
  });

  test('extracts readable ASCII slugs for mixed Chinese and English names and avoids collisions', () => {
    expect(suggestMissionId('ICSE 2027 论文修订', [], 'research')).toBe('icse-2027');
    expect(suggestMissionId('ICSE 2027 论文修订', ['icse-2027'], 'research')).toBe('icse-2027-2');
    expect(suggestMissionId('ICSE 2027 论文修订', ['ICSE-2027'], 'research')).toBe('icse-2027-2');
    expect(suggestMissionId('Next Release Plan!', [], 'general')).toBe('next-release-plan');
  });

  test('preserves already-valid IDs and handles empty or punctuation-only names', () => {
    expect(suggestMissionId('Muho-Dev', [], 'general')).toBe('Muho-Dev');
    expect(suggestMissionId('Muho-Dev', ['Muho-Dev'], 'general')).toBe('Muho-Dev-2');
    expect(suggestMissionId('acl_rebuttal', [], 'research')).toBe('acl_rebuttal');
    expect(suggestMissionId('   ', [], 'general')).toBe('');
    expect(suggestMissionId('---', [], 'general')).toBe('mission-1');
  });

  test('validates slug-safe Mission IDs strictly', () => {
    expect(isValidMissionId('icse-2027_v1')).toBe(true);
    expect(isValidMissionId('icse 2027')).toBe(false);
    expect(isValidMissionId('论文')).toBe(false);
    expect(isValidMissionId('')).toBe(false);
  });
});
