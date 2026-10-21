/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { TypewriterText } from '../src/components/TypewriterText';

const collectText = (tree: ReactTestRenderer.ReactTestRenderer): string => {
  let out = '';
  const walk = (node: any) => {
    if (node == null) return;
    if (typeof node === 'string') {
      out += node;
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node.children) node.children.forEach(walk);
  };
  walk(tree.toJSON());
  return out;
};

test('renders full text immediately when animation is off', () => {
  let tree: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<TypewriterText text="hello world" />);
  });
  expect(collectText(tree!)).toBe('hello world');
});

test('reveals characters progressively when animating', () => {
  jest.useFakeTimers();
  let tree: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<TypewriterText text="abcde" animate charDelay={10} />);
  });

  // Nothing typed yet (plus the caret character)
  expect(collectText(tree!).replace('▍', '')).toBe('');

  ReactTestRenderer.act(() => {
    jest.advanceTimersByTime(10);
  });
  expect(collectText(tree!).replace('▍', '')).toBe('a');

  ReactTestRenderer.act(() => {
    jest.advanceTimersByTime(20);
  });
  expect(collectText(tree!).replace('▍', '')).toBe('abc');

  // Completes and the caret disappears
  ReactTestRenderer.act(() => {
    jest.advanceTimersByTime(100);
  });
  expect(collectText(tree!)).toBe('abcde');
  jest.useRealTimers();
});

test('calls onDone exactly once when finished', () => {
  jest.useFakeTimers();
  const onDone = jest.fn();
  let tree: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<TypewriterText text="hi" animate charDelay={10} onDone={onDone} />);
  });
  ReactTestRenderer.act(() => {
    jest.advanceTimersByTime(200);
  });
  expect(onDone).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
});
