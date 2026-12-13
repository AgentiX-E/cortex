/**
 * The publish state machine: three states, one path forward, and a log that can prove it.
 *
 * The acceptance criterion is "DRAFT → IN-REVIEW → PUBLISHED only, with a decision log", and the two
 * halves of that sentence fail in different ways. Skipping a state publishes what no one reviewed;
 * a log that is *written but never checked* records a decision that no longer matches the state it
 * claims to explain. So every test below either walks the one legal path or tries to leave it.
 */

import { describe, expect, it } from 'vitest';

import {
  PUBLISH_REFUSAL_MEANING,
  PUBLISH_STATES,
  applyPublishDecision,
  readPublishRecord,
  startPublish,
  verifyPublishLog,
  type PublishAction,
  type PublishRecord,
  type PublishRefusal,
} from '../evolution/publish.js';

const SOURCE = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';

function opened(): PublishRecord {
  return startPublish({ id: 'onto-1', source: SOURCE });
}

function submitted(): PublishRecord {
  return accept(opened(), 'submit');
}

function accept(record: PublishRecord, action: PublishAction, overrides = {}): PublishRecord {
  const reading = applyPublishDecision(record, {
    action,
    actor: 'lambertyan',
    note: `${action} by the reviewer`,
    source: SOURCE,
    ...overrides,
  });
  if (!reading.ok) throw new Error(`${reading.reason}: ${reading.detail}`);
  return reading.record;
}

function refuse(record: PublishRecord, action: PublishAction, overrides = {}): PublishRefusal {
  const reading = applyPublishDecision(record, {
    action,
    actor: 'lambertyan',
    note: `${action} by the reviewer`,
    source: SOURCE,
    ...overrides,
  });
  if (reading.ok) throw new Error(`expected a refusal, got state ${reading.record.state}`);
  return reading.reason;
}

describe('the one legal path', () => {
  it('walks draft to in-review to published, one decision at a time', () => {
    expect(opened().state).toBe('draft');
    const review = submitted();
    expect(review.state).toBe('in-review');
    const published = accept(review, 'approve');
    expect(published.state).toBe('published');
  });

  it('records every decision with the transition it made', () => {
    const published = accept(submitted(), 'approve');
    expect(published.decisions).toHaveLength(2);
    expect(published.decisions[0]).toMatchObject({
      from: 'draft',
      to: 'in-review',
      action: 'submit',
      actor: 'lambertyan',
    });
    expect(published.decisions[1]).toMatchObject({
      from: 'in-review',
      to: 'published',
      action: 'approve',
    });
  });

  it('returns a submission to draft, which is the only step backwards', () => {
    const returned = accept(submitted(), 'return');
    expect(returned.state).toBe('draft');
    expect(returned.decisions).toHaveLength(2);
  });

  it('keeps the previous log as a prefix, so the record is append-only', () => {
    const review = submitted();
    const published = accept(review, 'approve');
    expect(published.decisions.slice(0, review.decisions.length)).toEqual(review.decisions);
    expect(Object.isFrozen(published.decisions)).toBe(true);
    expect(Object.isFrozen(published)).toBe(true);
  });
});

describe('leaving the path', () => {
  it('refuses draft to published, because that is the review nobody did', () => {
    expect(refuse(opened(), 'approve')).toBe('illegal-transition');
  });

  it('refuses to submit a submission already in review', () => {
    expect(refuse(submitted(), 'submit')).toBe('illegal-transition');
  });

  it('refuses anything after published, because a published version is not edited', () => {
    const published = accept(submitted(), 'approve');
    for (const action of ['submit', 'return', 'approve'] as const) {
      expect(refuse(published, action)).toBe('illegal-transition');
    }
  });

  it('refuses to approve a draft whose source moved since it was written', () => {
    expect(refuse(submitted(), 'approve', { source: 'sha256:moved' })).toBe('stale-draft');
  });

  it('refuses a decision with no actor, because an anonymous decision is not one', () => {
    expect(refuse(opened(), 'submit', { actor: '  ' })).toBe('no-reviewer');
  });

  it('refuses a decision with no note, because a log entry with no reason explains nothing', () => {
    expect(refuse(opened(), 'submit', { note: '' })).toBe('empty-note');
  });

  it('refuses an action it does not perform', () => {
    expect(refuse(opened(), 'withdraw' as PublishAction)).toBe('unknown-action');
  });

  it('reads a record a store handed back, and a value that is not a record at all', () => {
    const reading = readPublishRecord(opened());
    expect(reading.ok).toBe(true);
    if (reading.ok) expect(reading.record.state).toBe('draft');
    expect(readPublishRecord(null)).toMatchObject({ ok: false, reason: 'unknown-state' });
    expect(readPublishRecord('draft')).toMatchObject({ ok: false, reason: 'unknown-state' });
  });

  it('refuses a record whose state is not one of the three', () => {
    const reading = readPublishRecord({ ...opened(), state: 'archived' });
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.reason).toBe('unknown-state');
  });
});

describe('the log as evidence', () => {
  it('verifies a log that explains the state it is attached to', () => {
    const published = accept(submitted(), 'approve');
    expect(verifyPublishLog(published)).toEqual({ ok: true, decisions: 2 });
    expect(verifyPublishLog(opened())).toEqual({ ok: true, decisions: 0 });
  });

  it('refuses a log with a decision spliced out, because the seam no longer meets', () => {
    const published = accept(submitted(), 'approve');
    const spliced = { ...published, decisions: [published.decisions[1]!] };
    const reading = verifyPublishLog(spliced);
    expect(reading.ok).toBe(false);
    if (!reading.ok) expect(reading.reason).toBe('log-out-of-order');
  });

  it('refuses a record whose state disagrees with the last decision', () => {
    const published = accept(submitted(), 'approve');
    const relabelled = { ...published, state: 'in-review' as const };
    const reading = verifyPublishLog(relabelled);
    expect(reading.ok).toBe(false);
    if (!reading.ok) expect(reading.reason).toBe('log-out-of-order');
  });

  it('refuses a decision whose recorded transition is not the one its action performs', () => {
    const review = submitted();
    const forged = {
      ...review,
      decisions: [{ ...review.decisions[0]!, to: 'published' as const }],
    };
    const reading = verifyPublishLog(forged);
    expect(reading.ok).toBe(false);
    if (!reading.ok) expect(reading.reason).toBe('log-out-of-order');
  });
});

describe('the published vocabularies', () => {
  it('publishes three states and every refusal with one sentence each', () => {
    expect([...PUBLISH_STATES]).toEqual(['draft', 'in-review', 'published']);
    expect(Object.keys(PUBLISH_REFUSAL_MEANING).sort()).toEqual(
      [
        'empty-note',
        'illegal-transition',
        'log-out-of-order',
        'no-reviewer',
        'stale-draft',
        'unknown-action',
        'unknown-state',
      ].sort(),
    );
  });

  it('reaches every refusal in the enum, which is what makes the enum closed', () => {
    const reached = new Set<PublishRefusal>([
      refuse(opened(), 'approve'),
      refuse(submitted(), 'submit'),
      refuse(submitted(), 'approve', { source: 'sha256:moved' }),
      refuse(opened(), 'submit', { actor: '' }),
      refuse(opened(), 'submit', { note: '' }),
      refuse(opened(), 'withdraw' as PublishAction),
    ]);
    const badState = readPublishRecord({ ...opened(), state: 'archived' });
    if (!badState.ok) reached.add(badState.reason);
    const published = accept(submitted(), 'approve');
    const spliced = verifyPublishLog({ ...published, decisions: [] });
    if (!spliced.ok) reached.add(spliced.reason);
    expect([...reached].sort()).toEqual(Object.keys(PUBLISH_REFUSAL_MEANING).sort());
  });
});
