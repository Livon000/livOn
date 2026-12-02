/**
 * Background removal is a provider, not a hard dependency.
 *
 * The studio always has an on-device implementation (the canvas flood fill in
 * the editor), so a cloud service is a quality upgrade rather than a
 * requirement. If it is not configured, is slow, or answers with garbage, the
 * on-device provider takes over and the UI says which one ran.
 */

export type CutoutRequest = {
  /** `data:image/...;base64,...` of the source frame. */
  imageDataUrl: string;
  width: number;
  height: number;
  /** Colour distance 0–100; higher removes more of the background. */
  tolerance: number;
};

export type CutoutResult = {
  /** PNG mask: opaque where the subject is kept, transparent elsewhere. */
  maskDataUrl: string;
  provider: string;
};

export type BackgroundRemovalProvider = {
  id: string;
  label: string;
  /** False when credentials/config are missing; also used to skip in tests. */
  available: () => boolean;
  remove: (request: CutoutRequest) => Promise<CutoutResult>;
};

export class BackgroundRemovalError extends Error {
  constructor(message: string, readonly provider: string) {
    super(message);
    this.name = 'BackgroundRemovalError';
  }
}

export type CutoutOutcome = CutoutResult & {
  /** True when an earlier provider failed and this one answered. */
  fellBack: boolean;
  /** Why earlier providers were skipped or failed, for the toast/log. */
  notes: string[];
};

/**
 * Tries each provider in order and returns the first usable mask. Unavailable
 * providers are skipped without an error; failures are remembered and the next
 * provider is attempted. If every provider fails, the last real error is
 * thrown so the caller can say "cut it out by hand" instead of pretending the
 * background was removed.
 */
export async function removeBackground(
  providers: BackgroundRemovalProvider[],
  request: CutoutRequest
): Promise<CutoutOutcome> {
  const notes: string[] = [];
  let attempted = 0;
  let lastError: unknown = null;

  for (const provider of providers) {
    if (!provider.available()) {
      notes.push(`${provider.label} unavailable`);
      continue;
    }
    attempted += 1;
    try {
      const result = await provider.remove(request);
      if (!result?.maskDataUrl) {
        throw new BackgroundRemovalError('empty mask', provider.id);
      }
      return {
        ...result,
        provider: result.provider || provider.id,
        fellBack: attempted > 1,
        notes,
      };
    } catch (error) {
      lastError = error;
      notes.push(`${provider.label} failed`);
    }
  }

  if (lastError) {
    const message = lastError instanceof Error ? lastError.message : String(lastError);
    throw new BackgroundRemovalError(
      `Background removal failed (${message}). Use the eraser instead.`,
      'none'
    );
  }
  throw new BackgroundRemovalError(
    'Background removal is not available on this device.',
    'none'
  );
}

/** The always-present fallback: the editor's own canvas algorithm. */
export const onDeviceProvider = (
  run: (request: CutoutRequest) => Promise<CutoutResult>
): BackgroundRemovalProvider => ({
  id: 'on-device',
  label: 'On-device cutout',
  available: () => true,
  remove: run,
});

/**
 * Optional server cutout. It posts the frame to a Supabase edge function; the
 * function owns the model credentials, so nothing secret ships in the app.
 */
export const remoteProvider = (
  endpoint: string | null,
  token: string | null
): BackgroundRemovalProvider => ({
  id: 'remote',
  label: 'Server cutout',
  available: () => !!endpoint && !!token,
  remove: async request => {
    if (!endpoint || !token) {
      throw new BackgroundRemovalError('not configured', 'remote');
    }
    const response = await fetch(`${endpoint}/sticker-cutout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        image: request.imageDataUrl,
        width: request.width,
        height: request.height,
        tolerance: request.tolerance,
      }),
    });
    if (!response.ok) {
      throw new BackgroundRemovalError(`HTTP ${response.status}`, 'remote');
    }
    const body = (await response.json()) as { mask?: string };
    if (!body?.mask) throw new BackgroundRemovalError('no mask in response', 'remote');
    return { maskDataUrl: body.mask, provider: 'remote' };
  },
});

/**
 * Provider order: server first when configured (better edges), on-device
 * always second so the button never dead-ends.
 */
export const cutoutProviders = (
  local: (request: CutoutRequest) => Promise<CutoutResult>,
  remoteEndpoint?: string | null,
  token?: string | null
): BackgroundRemovalProvider[] => [
  remoteProvider(remoteEndpoint ?? null, token ?? null),
  onDeviceProvider(local),
];
