/**
 * Corom group photo — the badge must keep its identity whether it shows the
 * group's picture or its initials, and a broken URL must never leave a hole.
 */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Image, Text } from 'react-native';
import { CoromAvatar, initialsFor } from '../src/components/CoromAvatar';
import { useThemeStore } from '../src/theme';

function render(ui: React.ReactElement) {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(ui);
  });
  return tree!;
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map(node => String(node.props.children));
}

beforeEach(() => {
  useThemeStore.getState().reset();
});

describe('CoromAvatar', () => {
  it('derives initials from the corom name', () => {
    expect(initialsFor('Weekend Trip')).toBe('WT');
    expect(initialsFor('Corom')).toBe('CO');
    expect(initialsFor('   ')).toBe('#');
  });

  it('shows initials when the corom has no photo', () => {
    const tree = render(<CoromAvatar name="Weekend Trip" />);
    expect(texts(tree)).toContain('WT');
    expect(tree.root.findAllByType(Image)).toHaveLength(0);
  });

  it('shows the group photo when one is set', () => {
    const tree = render(<CoromAvatar name="Weekend Trip" uri="https://cdn.example/c.jpg" />);
    const images = tree.root.findAllByType(Image);
    expect(images).toHaveLength(1);
    expect(images[0].props.source).toEqual({ uri: 'https://cdn.example/c.jpg' });
    expect(texts(tree)).not.toContain('WT');
  });

  it('falls back to initials if the photo fails to load', () => {
    const tree = render(<CoromAvatar name="Weekend Trip" uri="https://cdn.example/broken.jpg" />);
    ReactTestRenderer.act(() => {
      tree.root.findAllByType(Image)[0].props.onError();
    });
    expect(tree.root.findAllByType(Image)).toHaveLength(0);
    expect(texts(tree)).toContain('WT');
  });

  it('tries again when a new photo is chosen', () => {
    const tree = render(<CoromAvatar name="Weekend Trip" uri="https://cdn.example/broken.jpg" />);
    ReactTestRenderer.act(() => {
      tree.root.findAllByType(Image)[0].props.onError();
    });

    ReactTestRenderer.act(() => {
      tree.update(<CoromAvatar name="Weekend Trip" uri="https://cdn.example/fixed.jpg" />);
    });

    const images = tree.root.findAllByType(Image);
    expect(images).toHaveLength(1);
    expect(images[0].props.source).toEqual({ uri: 'https://cdn.example/fixed.jpg' });
  });
});
