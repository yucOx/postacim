import { expect, it } from 'vitest';
import { pipPosition, pipWidth } from './pipLayout';

const area = { left: 16, top: 16, right: 984, bottom: 600 };

it('fits small screens and limits desktop width', () => {
  expect(pipWidth(460, 304)).toBe(304);
  expect(pipWidth(200, 980)).toBe(248);
  expect(pipWidth(900, 980)).toBe(640);
});

it('anchors to the composer and adjusts when the keyboard opens', () => {
  const corner = { x: -1, y: -1 };
  expect(pipPosition(corner, area, 310, 219)).toEqual({ x: 674, y: 381 });
  expect(pipPosition(corner, { ...area, bottom: 400 }, 310, 219)).toEqual({ x: 674, y: 181 });
});

it('snaps near edges only on release and leaves free positions unchanged', () => {
  const near = { x: 30, y: 245 };
  expect(pipPosition(near, area, 310, 219)).toEqual(near);
  expect(pipPosition(near, area, 310, 219, true)).toEqual({ x: 16, y: 245 });
  expect(pipPosition({ x: 661, y: 360 }, area, 310, 219, true)).toEqual({ x: 674, y: 381 });
});

it('keeps the handle visible when the height is constrained', () => {
  expect(pipPosition({ x: 800, y: 700 }, { ...area, top: 150, bottom: 270 }, 460, 300))
    .toEqual({ x: 524, y: 150 });
});
