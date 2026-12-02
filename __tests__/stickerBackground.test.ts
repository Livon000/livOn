import {
  BackgroundRemovalError,
  removeBackground,
  cutoutProviders,
  onDeviceProvider,
  remoteProvider,
  type BackgroundRemovalProvider,
  type CutoutRequest,
} from '../src/stickers/background';

const request: CutoutRequest = {
  imageDataUrl: 'data:image/png;base64,AAAA',
  width: 512,
  height: 512,
  tolerance: 40,
};

const ok = (id: string): BackgroundRemovalProvider => ({
  id,
  label: id,
  available: () => true,
  remove: async () => ({ maskDataUrl: `data:image/png;base64,${id}`, provider: id }),
});

const broken = (id: string): BackgroundRemovalProvider => ({
  id,
  label: id,
  available: () => true,
  remove: async () => {
    throw new Error('boom');
  },
});

const offline = (id: string): BackgroundRemovalProvider => ({
  id,
  label: id,
  available: () => false,
  remove: async () => ({ maskDataUrl: 'never', provider: id }),
});

describe('background removal providers', () => {
  it('uses the on-device cutout when no server is configured', async () => {
    const outcome = await removeBackground([offline('remote'), ok('on-device')], request);
    expect(outcome.provider).toBe('on-device');
    expect(outcome.fellBack).toBe(false);
    expect(outcome.notes).toContain('remote unavailable');
  });

  it('falls back to the device when the server fails', async () => {
    const outcome = await removeBackground([broken('remote'), ok('on-device')], request);
    expect(outcome.provider).toBe('on-device');
    expect(outcome.fellBack).toBe(true);
    expect(outcome.notes).toContain('remote failed');
  });

  it('falls back when a provider answers without a mask', async () => {
    const empty: BackgroundRemovalProvider = {
      id: 'remote',
      label: 'remote',
      available: () => true,
      remove: async () => ({ maskDataUrl: '', provider: 'remote' }),
    };
    const outcome = await removeBackground([empty, ok('on-device')], request);
    expect(outcome.provider).toBe('on-device');
    expect(outcome.fellBack).toBe(true);
  });

  it('reports a usable message when every provider fails', async () => {
    await expect(removeBackground([broken('remote'), broken('on-device')], request)).rejects.toMatchObject({
      name: 'BackgroundRemovalError',
    });
    await expect(removeBackground([broken('remote'), broken('on-device')], request)).rejects.toThrow(
      /eraser/
    );
  });

  it('says so when nothing is available', async () => {
    await expect(
      removeBackground([offline('remote'), offline('on-device')], request)
    ).rejects.toBeInstanceOf(BackgroundRemovalError);
  });

  it('orders the server first and the device second', () => {
    const providers = cutoutProviders(async () => ({ maskDataUrl: 'm', provider: 'on-device' }), null, null);
    expect(providers.map(p => p.id)).toEqual(['remote', 'on-device']);
    expect(providers[0].available()).toBe(false);
    expect(providers[1].available()).toBe(true);
  });

  it('only enables the remote provider with both endpoint and token', () => {
    expect(remoteProvider(null, 'token').available()).toBe(false);
    expect(remoteProvider('https://example.test/functions/v1', null).available()).toBe(false);
    expect(remoteProvider('https://example.test/functions/v1', 'token').available()).toBe(true);
  });

  it('the on-device provider is always available', () => {
    expect(onDeviceProvider(async () => ({ maskDataUrl: 'm', provider: 'on-device' })).available()).toBe(
      true
    );
  });
});
