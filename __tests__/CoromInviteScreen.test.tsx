/**
 * Corom group photo — wiring test.
 *
 * Device taps are unreliable, so this drives the same handlers the buttons do:
 * the sheet opens, the picked file is uploaded once, the corom is pointed at
 * the returned URL, and a failure changes nothing. Only the creator sees the
 * controls; the database is the real gate, but the UI should not offer what it
 * cannot do.
 */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Alert, Image, Text, TouchableOpacity } from 'react-native';

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));
jest.mock('../src/api', () => ({
  api: {
    chatInfo: jest.fn(),
    coromMembers: jest.fn(),
    uploadCoromPhoto: jest.fn(),
    setCoromAvatar: jest.fn(),
  },
}));
jest.mock('../src/haptics', () => ({ haptic: jest.fn() }));
jest.mock('../src/qr', () => ({
  generateQr: jest.fn(),
  invitePayload: jest.fn(),
  supportsQr: false,
}));
jest.mock('../src/SessionContext', () => ({
  useSession: () => ({ user: { id: 'me', name: 'Me' } }),
}));
// Keep the sheet's own layout out of this test: only its wiring matters here.
jest.mock('../src/components/AvatarSheet', () => {
  const React = require('react');
  const { Text, TouchableOpacity, View } = require('react-native');
  return {
    __esModule: true,
    default: ({ visible, eyebrow, hasPhoto, onCamera, onLibrary, onRemove }: any) =>
      visible
        ? React.createElement(
            View,
            null,
            React.createElement(Text, null, eyebrow),
            React.createElement(TouchableOpacity, { onPress: onCamera }, React.createElement(Text, null, 'TAKE')),
            React.createElement(TouchableOpacity, { onPress: onLibrary }, React.createElement(Text, null, 'GALLERY')),
            hasPhoto
              ? React.createElement(
                  TouchableOpacity,
                  { onPress: onRemove },
                  React.createElement(Text, null, 'REMOVE')
                )
              : null
          )
        : null,
    createAvatarSheetMock: true,
  };
});

import { launchImageLibrary } from 'react-native-image-picker';
import { api } from '../src/api';
import CoromInviteScreen from '../src/screens/CoromInviteScreen';
import { useThemeStore } from '../src/theme';

const picker = launchImageLibrary as unknown as jest.Mock;
const chatInfo = api.chatInfo as unknown as jest.Mock;
const members = api.coromMembers as unknown as jest.Mock;
const upload = api.uploadCoromPhoto as unknown as jest.Mock;
const setAvatar = api.setCoromAvatar as unknown as jest.Mock;

const ASSET = { uri: 'file:///tmp/group.jpg', fileName: 'group.jpg', type: 'image/jpeg' };

let mounted: ReactTestRenderer.ReactTestRenderer[] = [];

function render(isCreator: boolean) {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <CoromInviteScreen
        route={{ params: { chatId: 'corom-1', name: 'Weekend Trip', isCreator } }}
        navigation={{ goBack: jest.fn() }}
      />
    );
  });
  mounted.push(tree!);
  return tree!;
}

function button(tree: ReactTestRenderer.ReactTestRenderer, label: string) {
  const found = tree.root
    .findAllByType(TouchableOpacity)
    .find(node => node.findAllByType(Text).some(t => t.props.children === label));
  if (!found) throw new Error(`No button labelled ${label}`);
  return found;
}

function hasText(tree: ReactTestRenderer.ReactTestRenderer, value: string) {
  return tree.root.findAllByType(Text).some(t => t.props.children === value);
}

async function flush() {
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setTimeout(() => resolve(), 0));
    await new Promise<void>(resolve => setTimeout(() => resolve(), 0));
  });
}

async function press(node: any) {
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
    await new Promise<void>(resolve => setTimeout(() => resolve(), 0));
    await new Promise<void>(resolve => setTimeout(() => resolve(), 0));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  useThemeStore.getState().reset();
  chatInfo.mockResolvedValue({
    id: 'corom-1',
    type: 'corom',
    name: 'Weekend Trip',
    avatarUrl: null,
    createdBy: 'me',
  });
  members.mockResolvedValue({ members: [] });
  upload.mockResolvedValue({ url: 'https://cdn.example/corom-1.jpg' });
  setAvatar.mockResolvedValue({ avatarUrl: 'https://cdn.example/corom-1.jpg' });
});

afterEach(() => {
  ReactTestRenderer.act(() => {
    mounted.forEach(tree => tree.unmount());
  });
  mounted = [];
});

describe('corom group photo', () => {
  it('uploads a picked photo once and points the corom at it', async () => {
    const tree = render(true);
    await flush();

    await press(button(tree, 'ADD A PHOTO'));
    expect(hasText(tree, 'COROM PHOTO')).toBe(true);

    picker.mockResolvedValue({ assets: [ASSET] });
    await press(button(tree, 'GALLERY'));

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith('corom-1', ASSET.uri, ASSET.fileName, ASSET.type);
    expect(setAvatar).toHaveBeenCalledWith('corom-1', 'https://cdn.example/corom-1.jpg');

    // The screen switched to the uploaded picture without a reload.
    const images = tree.root.findAllByType(Image);
    expect(images.some(img => img.props.source?.uri === 'https://cdn.example/corom-1.jpg')).toBe(
      true
    );
    expect(hasText(tree, 'CHANGE PHOTO')).toBe(true);
  });

  it('does nothing when the gallery is cancelled', async () => {
    const tree = render(true);
    await flush();

    await press(button(tree, 'ADD A PHOTO'));
    picker.mockResolvedValue({ didCancel: true });
    await press(button(tree, 'GALLERY'));

    expect(upload).not.toHaveBeenCalled();
    expect(setAvatar).not.toHaveBeenCalled();
    expect(hasText(tree, 'ADD A PHOTO')).toBe(true);
  });

  it('keeps the old photo and explains when the upload fails', async () => {
    chatInfo.mockResolvedValue({
      id: 'corom-1',
      type: 'corom',
      name: 'Weekend Trip',
      avatarUrl: 'https://cdn.example/old.jpg',
      createdBy: 'me',
    });
    upload.mockRejectedValue(new Error('Upload failed'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

    const tree = render(true);
    await flush();

    await press(button(tree, 'CHANGE PHOTO'));
    picker.mockResolvedValue({ assets: [ASSET] });
    await press(button(tree, 'GALLERY'));

    expect(alert).toHaveBeenCalledWith('Could not set the corom photo', 'Upload failed');
    expect(setAvatar).not.toHaveBeenCalled();
    const images = tree.root.findAllByType(Image);
    expect(images.some(img => img.props.source?.uri === 'https://cdn.example/old.jpg')).toBe(true);
  });

  it('removes the photo and goes back to initials', async () => {
    chatInfo.mockResolvedValue({
      id: 'corom-1',
      type: 'corom',
      name: 'Weekend Trip',
      avatarUrl: 'https://cdn.example/old.jpg',
      createdBy: 'me',
    });
    setAvatar.mockResolvedValue({ avatarUrl: null });

    const tree = render(true);
    await flush();

    await press(button(tree, 'CHANGE PHOTO'));
    await press(button(tree, 'REMOVE'));

    expect(setAvatar).toHaveBeenCalledWith('corom-1', null);
    expect(upload).not.toHaveBeenCalled();
    expect(tree.root.findAllByType(Image)).toHaveLength(0);
    expect(hasText(tree, 'ADD A PHOTO')).toBe(true);
  });

  it('does not offer photo controls to a member who did not create the corom', async () => {
    chatInfo.mockResolvedValue({
      id: 'corom-1',
      type: 'corom',
      name: 'Weekend Trip',
      avatarUrl: null,
      createdBy: 'someone-else',
    });

    const tree = render(false);
    await flush();

    expect(hasText(tree, 'ADD A PHOTO')).toBe(false);
    expect(hasText(tree, 'CHANGE PHOTO')).toBe(false);
    // Still a solid group identity for everyone else.
    expect(hasText(tree, 'WT')).toBe(true);
  });
});
