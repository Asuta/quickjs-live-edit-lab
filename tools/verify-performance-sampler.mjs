import assert from 'node:assert/strict';
import test from 'node:test';
import {createPerformanceSampler} from '../framework/runtime/performance-sampler.mjs';

test('report mean presentation interval and all measured host work per successful frame', () => {
  let time = 0;
  const sampler = createPerformanceSampler(() => time);
  const work = ms => { time += ms; };
  assert.deepEqual(sampler.update('ready'), {phase: 'ready', frameMs: null, cpuMs: null, cpuStages: {}});
  assert.equal(sampler.measure(() => { work(900); return 7; }), 7);
  assert.deepEqual(sampler.update('playing', {presented: true}), {phase: 'playing', frameMs: null, cpuMs: null, cpuStages: {}});

  let stats;
  for (let i = 0; i < 25; i++) {
    const start = time;
    sampler.measure(() => sampler.measure(() => work(1), 'input'), 'input'); // Same-input reentry counts once.
    assert.equal(sampler.update('playing'), undefined);
    sampler.measure(() => {
      sampler.measure(() => work(3), 'game');
      sampler.measure(() => { work(4); sampler.measure(() => work(1), 'game'); }, 'physics');
      sampler.measure(() => { sampler.measure(() => work(2), 'update'); work(2); }, 'submit');
      sampler.measure(() => work(.5), 'hud');
      work(.5); // Other host work stays in the total.
    });
    time = start + (i % 2 ? 24 : 16);
    stats = sampler.update('playing', {presented: true});
    assert.equal(stats, undefined);
  }
  work(4); // Refresh the completed 500 ms window without adding a presentation.
  stats = sampler.update('playing');
  assert.deepEqual(stats, {phase: 'playing', frameMs: 496 / 25, cpuMs: 14,
    cpuStages: {input: 1, game: 4, physics: 4, update: 2, submit: 2, hud: .5}});

  sampler.measure(() => work(400), 'update'); // No presentation for this work.
  const paused = sampler.update('paused', {presented: true});
  assert.deepEqual(paused, {...stats, phase: 'paused'});
  assert.equal(sampler.update('paused'), undefined);
  sampler.measure(() => work(60_000));
  assert.deepEqual(sampler.update('paused', {refresh: true}), paused);

  sampler.update('playing');
  sampler.measure(() => work(2));
  work(10);
  sampler.update('playing', {presented: true});
  sampler.measure(() => work(6));
  work(10);
  sampler.update('playing', {presented: true});
  assert.deepEqual(sampler.update('paused'), {phase: 'paused', frameMs: 16, cpuMs: 4, cpuStages: {}});
});

test('average every interval in the window and keep the last presentation as the next baseline', () => {
  let time = 0;
  const sampler = createPerformanceSampler(() => time);
  sampler.update('playing', {presented: true});
  let sample;
  for (let i = 0; i < 300; i++) {
    time += i < 100 ? 3 : 1;
    sample = sampler.update('playing', {presented: true});
  }
  assert.deepEqual(sample, {phase: 'playing', frameMs: 500 / 300, cpuMs: 0, cpuStages: {}});
  time += 18;
  sampler.update('playing', {presented: true});
  assert.deepEqual(sampler.update('paused'), {phase: 'paused', frameMs: 18, cpuMs: 0, cpuStages: {}});
});

test('propagate callback errors, release the outer scope and wait for two presentations for an interval', () => {
  let time = 0;
  const sampler = createPerformanceSampler(() => time);
  const error = Error('original failure');
  sampler.update('playing');
  assert.throws(() => sampler.measure(() => {
    time++;
    sampler.measure(() => { time += 2; throw error; });
  }), e => e === error);
  assert.equal(sampler.measure(() => { time += 4; return 42; }), 42);
  sampler.update('playing', {presented: true});
  assert.deepEqual(sampler.update('fault'), {phase: 'fault', frameMs: null, cpuMs: 7, cpuStages: {}});
});
