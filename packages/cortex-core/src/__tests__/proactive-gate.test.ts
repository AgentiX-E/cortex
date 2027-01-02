import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OVERLAP_THRESHOLD,
  PROACTIVE_ENV,
  ProactiveConfigError,
  SESSION_ENV,
  proactiveOverlap,
  resolveProactiveSwitch,
  scoreOverlap,
} from '../proactive/gate.js';
import type { ProactiveSwitchInput } from '../proactive/types.js';

describe('resolveProactiveSwitch', () => {
  it('lets a programmatic boolean win over the object and the environment', () => {
    expect(resolveProactiveSwitch(true, { CORTEX_PROACTIVE: '0' })).toEqual({ enabled: true });
    expect(resolveProactiveSwitch(false, { CORTEX_PROACTIVE: '1' })).toEqual({ enabled: false });
  });

  it('lets an { enabled } option win over the environment', () => {
    expect(resolveProactiveSwitch({ enabled: true }, { CORTEX_PROACTIVE: 'off' })).toEqual({
      enabled: true,
    });
    expect(resolveProactiveSwitch({ enabled: false }, { CORTEX_PROACTIVE: 'on' })).toEqual({
      enabled: false,
    });
  });

  it('reads all ten environment spellings case-insensitively and trims them', () => {
    for (const spelling of ['1', 'true', 'yes', 'on', 'TRUE', ' Yes ', 'ON']) {
      expect(resolveProactiveSwitch(undefined, { CORTEX_PROACTIVE: spelling })).toEqual({
        enabled: true,
      });
    }
    for (const spelling of ['0', 'false', 'no', 'off', 'FALSE', ' No ', 'OFF']) {
      expect(resolveProactiveSwitch(undefined, { CORTEX_PROACTIVE: spelling })).toEqual({
        enabled: false,
      });
    }
  });

  it('defaults to off when the input is absent or the variable is empty', () => {
    expect(resolveProactiveSwitch(undefined, {})).toEqual({ enabled: false });
    expect(resolveProactiveSwitch(undefined, { CORTEX_PROACTIVE: '   ' })).toEqual({
      enabled: false,
    });
  });

  it('uses the same rule for the session switch name', () => {
    expect(SESSION_ENV).toBe('CORTEX_SESSION');
    expect(resolveProactiveSwitch(undefined, { CORTEX_SESSION: 'yes' }, SESSION_ENV)).toEqual({
      enabled: true,
    });
    expect(() =>
      resolveProactiveSwitch(undefined, { CORTEX_SESSION: 'nope' }, SESSION_ENV),
    ).toThrow(ProactiveConfigError);
  });

  it('throws a named configuration error on an unknown environment value', () => {
    expect(() => resolveProactiveSwitch(undefined, { CORTEX_PROACTIVE: 'maybe' })).toThrow(
      ProactiveConfigError,
    );
    expect(() => resolveProactiveSwitch(undefined, { CORTEX_PROACTIVE: 'maybe' })).toThrow(
      /invalid CORTEX_PROACTIVE value "maybe": expected one of 1\/true\/yes\/on or 0\/false\/no\/off/,
    );
    expect(PROACTIVE_ENV).toBe('CORTEX_PROACTIVE');
  });

  it('throws a named configuration error on malformed option objects', () => {
    expect(() =>
      resolveProactiveSwitch({ enabled: 'yes' } as unknown as ProactiveSwitchInput, {}),
    ).toThrow(/invalid CORTEX_PROACTIVE switch: expected a boolean or \{ enabled: boolean \}/);
    expect(() => resolveProactiveSwitch('on' as unknown as ProactiveSwitchInput, {})).toThrow(
      ProactiveConfigError,
    );
  });
});

describe('overlap scoring', () => {
  it('scores full and partial coverage of the informative target words', () => {
    expect(DEFAULT_OVERLAP_THRESHOLD).toBe(0.4);
    expect(scoreOverlap('the expense report is ready', ['expense report'])).toBe(1);
    expect(scoreOverlap('the report is ready', ['expense report'])).toBe(0.5);
    expect(scoreOverlap('nothing relevant here', ['expense report'])).toBe(0);
  });

  it('returns zero for an empty observation, a blank target or a stopword-only target', () => {
    expect(scoreOverlap('', ['expense report'])).toBe(0);
    expect(scoreOverlap('   ', ['expense report'])).toBe(0);
    expect(scoreOverlap('expense report', ['the and of'])).toBe(0);
    expect(scoreOverlap('expense report', [''])).toBe(0);
  });

  it('ignores punctuation, case and stopwords on both sides', () => {
    expect(scoreOverlap('EXPENSE, report!', ['expense report'])).toBe(1);
    expect(scoreOverlap('the expense of the report', ['the expense report'])).toBe(1);
    expect(scoreOverlap('expense report', ['expense expense report'])).toBe(1);
    expect(scoreOverlap('expense report', ['expense report', 'report'])).toBe(1);
  });

  it('matches a non-ASCII target as a substring because CJK text has no word spaces', () => {
    expect(scoreOverlap('页面显示提交报销入口', ['报销单', '周五'])).toBe(0);
    expect(scoreOverlap('请在周五前提交报销单', ['报销单', '周五'])).toBe(1);
    expect(scoreOverlap('提交了报销单', ['报销单', '周五'])).toBe(0.5);
  });

  it('treats proactiveOverlap as the default-threshold predicate', () => {
    expect(proactiveOverlap('report is ready', 'expense report')).toBe(true);
    expect(proactiveOverlap('nothing here', 'expense report')).toBe(false);
    expect(proactiveOverlap('report is ready', 'expense report', 1)).toBe(false);
    expect(proactiveOverlap('report is ready', 'expense report', 0.5)).toBe(true);
  });
});
