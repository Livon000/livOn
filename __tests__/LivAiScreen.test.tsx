/**
 * Liv AI background picker — wiring test.
 *
 * Device taps on the OnePlus are unreliable, so this drives the real button
 * handlers: PHOTO must open the gallery, upload exactly once, and only then
 * switch the wallpaper. Failures must change nothing.
 */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Alert, Text, TouchableOpacity } from 'react-native';

jest.mock('react-native-image-picker', () => ({ launchImageLibrary: jest.fn() }));
jest.mock('../src/api', () => ({ api: { uploadBackground: jest.fn() } }));
jest.mock('../src/livai/client', () => ({ askLivAi: jest.fn() }));
jest.mock('../src/livai/photo', () => ({ analyzeBackground: jest.fn() }));
jest.mock('../src/haptics', () => ({ haptic: jest.fn() }));

import { launchImageLibrary } from 'react-native-image-picker';
import { api } from '../src/api';
import { analyzeBackground } from '../src/livai/photo';
import LivAiScreen from '../src/screens/LivAiScreen';
import { useThemeStore } from '../src/theme';

const picker = launchImageLibrary as unknown as jest.Mock;
const upload = api.uploadBackground as unknown as jest.Mock;
const analyze = analyzeBackground as unknown as jest.Mock;

const ASSET = {
  uri: 'file:///tmp/beach.jpg',
  fileName: 'beach.jpg',
  type: 'image/jpeg',
};

let mounted: ReactTestRenderer.ReactTestRenderer[] = [];

function render() {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <LivAiScreen
        navigation={{
          goBack: jest.fn(),
          // Liv AI is also a tab destination; the header hides its chevron there.
          getState: () => ({ type: 'tab' }),
          canGoBack: () => false,
        }}
      />
    );
  });
  mounted.push(tree!);
  return tree!;
}

function chip(tree: ReactTestRenderer.ReactTestRenderer, label: string) {
  const found = tree.root
    .findAllByType(TouchableOpacity)
    .find(node => node.findAllByType(Text).some(t => t.props.children === label));
  if (!found) throw new Error(`No chip labelled ${label}`);
  return found;
}

async function press(node: any) {
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
    // pickBackground is async and not returned by onPress; flush its chain.
    await new Promise<void>(resolve => setTimeout(() => resolve(), 0));
    await new Promise<void>(resolve => setTimeout(() => resolve(), 0));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  analyze.mockResolvedValue(null);
  useThemeStore.getState().reset();
});

afterEach(() => {
  ReactTestRenderer.act(() => {
    mounted.forEach(tree => tree.unmount());
  });
  mounted = [];
});

describe('Liv AI chat backgrounds', () => {
  it('uploads a picked photo once and switches the wallpaper to it', async () => {
    picker.mockResolvedValue({ assets: [ASSET] });
    upload.mockResolvedValue({ url: 'https://cdn.example/beach.jpg' });

    const tree = render();
    await press(chip(tree, 'PHOTO'));

    expect(picker).toHaveBeenCalledWith(
      expect.objectContaining({ mediaType: 'photo', selectionLimit: 1 })
    );
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith(ASSET.uri, ASSET.fileName, ASSET.type);

    const chat = useThemeStore.getState().chat;
    expect(chat.wallpaper).toBe('photo');
    expect(chat.wallpaperImage).toBe('https://cdn.example/beach.jpg');
  });

  it('does not upload or change anything when the gallery is cancelled', async () => {
    picker.mockResolvedValue({ didCancel: true });

    const tree = render();
    await press(chip(tree, 'PHOTO'));

    expect(upload).not.toHaveBeenCalled();
    expect(useThemeStore.getState().chat.wallpaper).toBe('plain');
  });

  it('keeps the old background and explains when the upload fails', async () => {
    picker.mockResolvedValue({ assets: [ASSET] });
    upload.mockRejectedValue(new Error('Upload failed'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

    const tree = render();
    await press(chip(tree, 'PHOTO'));

    expect(alert).toHaveBeenCalledWith('Could not set background', 'Upload failed');
    expect(useThemeStore.getState().chat.wallpaper).toBe('plain');
    expect(useThemeStore.getState().chat.wallpaperImage).toBeNull();
  });

  it('switches back to plain and forgets the photo on REMOVE', async () => {
    ReactTestRenderer.act(() => {
      useThemeStore.getState().patch({
        chat: { wallpaper: 'photo', wallpaperImage: 'https://cdn.example/beach.jpg' },
      });
    });

    const tree = render();
    await press(chip(tree, 'REMOVE PHOTO'));

    const chat = useThemeStore.getState().chat;
    expect(chat.wallpaper).toBe('plain');
    expect(chat.wallpaperImage).toBeNull();
    expect(upload).not.toHaveBeenCalled();
  });

  it('gradient and plain chips repaint without touching the network', async () => {
    ReactTestRenderer.act(() => {
      useThemeStore.getState().patch({
        chat: { wallpaper: 'photo', wallpaperImage: 'https://cdn.example/beach.jpg' },
      });
    });

    const tree = render();
    await press(chip(tree, 'GRADIENT'));

    expect(useThemeStore.getState().chat.wallpaper).toBe('gradient');
    expect(picker).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('applies the wash Liv AI picks for the photo and says why', async () => {
    picker.mockResolvedValue({ assets: [ASSET] });
    upload.mockResolvedValue({ url: 'https://cdn.example/beach.jpg' });
    analyze.mockResolvedValue({
      brightness: 'light',
      scrim: 0.6,
      tint: '#0B2A4A',
      warning: null,
      note: 'Bright beach light, so I strengthened the wash.',
    });

    const tree = render();
    await press(chip(tree, 'PHOTO'));

    expect(analyze).toHaveBeenCalledWith('https://cdn.example/beach.jpg');
    const chat = useThemeStore.getState().chat;
    expect(chat.wallpaperScrim).toBe(0.6);
    expect(chat.wallpaperTint).toBe('#0B2A4A');
    const texts = tree.root.findAllByType(Text).map(t => t.props.children);
    expect(texts).toContain('Bright beach light, so I strengthened the wash.');
  });

  it('prefers the warning when the photo will be hard to read', async () => {
    picker.mockResolvedValue({ assets: [ASSET] });
    upload.mockResolvedValue({ url: 'https://cdn.example/busy.jpg' });
    analyze.mockResolvedValue({
      brightness: 'mid',
      scrim: 0.7,
      tint: '#111111',
      warning: 'This photo is very busy, so text may still be hard to read.',
      note: 'Tuned the wash.',
    });

    const tree = render();
    await press(chip(tree, 'PHOTO'));

    const texts = tree.root.findAllByType(Text).map(t => t.props.children);
    expect(texts).toContain('This photo is very busy, so text may still be hard to read.');
    expect(texts).not.toContain('Tuned the wash.');
  });

  it('keeps the neutral wash and the photo when Liv AI cannot read it', async () => {
    picker.mockResolvedValue({ assets: [ASSET] });
    upload.mockResolvedValue({ url: 'https://cdn.example/beach.jpg' });
    analyze.mockResolvedValue(null);

    const tree = render();
    await press(chip(tree, 'PHOTO'));

    const chat = useThemeStore.getState().chat;
    expect(chat.wallpaper).toBe('photo');
    expect(chat.wallpaperImage).toBe('https://cdn.example/beach.jpg');
    expect(chat.wallpaperScrim).toBe(0.5);
    expect(chat.wallpaperTint).toBeNull();
    const texts = tree.root.findAllByType(Text).map(t => t.props.children);
    expect(texts).toContain(
      'Your photo is behind the chat. Say “remove the photo background” to undo.'
    );
  });

  it('clears the AI wash when the photo is removed', async () => {
    ReactTestRenderer.act(() => {
      useThemeStore.getState().patch({
        chat: {
          wallpaper: 'photo',
          wallpaperImage: 'https://cdn.example/beach.jpg',
          wallpaperScrim: 0.7,
          wallpaperTint: '#0B2A4A',
        },
      });
    });

    const tree = render();
    await press(chip(tree, 'REMOVE PHOTO'));

    const chat = useThemeStore.getState().chat;
    expect(chat.wallpaperScrim).toBe(0.5);
    expect(chat.wallpaperTint).toBeNull();
  });
});
