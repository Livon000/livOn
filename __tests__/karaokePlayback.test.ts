import { registerKaraokeStopper, stopOtherKaraoke } from '../src/karaokePlayback';

/**
 * The registry is the only thing stopping two karaoke bubbles from performing
 * over each other, so it is worth pinning down.
 */
describe('karaoke playback registry', () => {
  it('stops every registered performance except the caller', () => {
    const first = jest.fn();
    const second = jest.fn();
    const caller = jest.fn();
    const offFirst = registerKaraokeStopper(first);
    const offSecond = registerKaraokeStopper(second);
    const offCaller = registerKaraokeStopper(caller);

    stopOtherKaraoke(caller);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(caller).not.toHaveBeenCalled();

    offFirst();
    offSecond();
    offCaller();
  });

  it('stops everyone when no caller is given', () => {
    const stop = jest.fn();
    const off = registerKaraokeStopper(stop);

    stopOtherKaraoke();

    expect(stop).toHaveBeenCalledTimes(1);
    off();
  });

  it('forgets a bubble once it unregisters', () => {
    const stop = jest.fn();
    const off = registerKaraokeStopper(stop);
    off();

    stopOtherKaraoke();

    expect(stop).not.toHaveBeenCalled();
  });

  it('survives a stopper unregistering another mid-sweep', () => {
    const order: string[] = [];
    let offSecond = () => {};
    const offFirst = registerKaraokeStopper(() => {
      order.push('first');
      offSecond();
    });
    offSecond = registerKaraokeStopper(() => order.push('second'));

    expect(() => stopOtherKaraoke()).not.toThrow();
    expect(order).toContain('first');

    offFirst();
  });
});
