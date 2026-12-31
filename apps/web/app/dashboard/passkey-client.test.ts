import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enrolPasskey, sendWithStepUp } from './passkey-client';

const authenticate = vi.hoisted(() => vi.fn());
vi.mock('@simplewebauthn/browser', () => ({ startAuthentication: authenticate }));

const request = vi.fn<typeof fetch>();
const redirect = vi.fn();
const send = vi.fn<(headers: Record<string, string>) => Promise<Response>>();
const action = () => sendWithStepUp({ action: 'audit.export' }, send);
const canceled = 'Passkey confirmation canceled or timed out. Nothing changed.';

beforeEach(() => {
  vi.stubGlobal('window', { location: { assign: redirect.mockReset() } });
  vi.stubGlobal('fetch', request.mockReset());
  authenticate.mockReset().mockResolvedValue({ id: 'test-key' });
  send.mockReset().mockResolvedValueOnce(new Response(null, { status: 428 }))
    .mockImplementation(async () => Response.json({ ok: true }));
  request.mockImplementation(async path => {
    switch (path) {
      case '/api/passkeys': return Response.json([{ id: 'test-key' }]);
      case '/api/step-up/options': return Response.json({ challenge: 'challenge' });
      case '/api/step-up/verify': return Response.json({ proof: 'signed' });
      case '/api/step-up/sign-in': return Response.json({ proof: 'sign-in' });
      default: throw new Error('Unexpected confirmation request');
    }
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

function stopped(expectedSends = 1) {
  expect(request.mock.calls.map(([path]) => path)).not.toContain('/api/step-up/sign-in');
  expect(redirect).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(expectedSends);
}

describe('R08 step-up confirmation', () => {
  it.each(['NotAllowedError', 'AbortError'])('cancel-then-no-fallback (%s)', async name => {
    authenticate.mockRejectedValueOnce(new DOMException('Private platform details', name));
    await expect(action()).rejects.toThrow(canceled);
    expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/passkeys', '/api/step-up/options']);
    stopped();
  });

  it.each([503, 401, 200])('does not treat a failed or malformed key list (%i) as empty', async status => {
    request.mockResolvedValueOnce(Response.json({}, { status }));
    await expect(action()).rejects.toThrow(/check your passkeys/i);
    expect(authenticate).not.toHaveBeenCalled();
    stopped();
  });

  it('stops if verification fails', async () => {
    request.mockResolvedValueOnce(Response.json([{ id: 'test-key' }]))
      .mockResolvedValueOnce(Response.json({ challenge: 'challenge' }))
      .mockResolvedValueOnce(Response.json({ error: 'invalid' }, { status: 400 }));
    await expect(action()).rejects.toThrow(/could not verify/i);
    expect(authenticate).toHaveBeenCalledOnce();
    stopped();
  });

  it('never sends a verified action again after losing the response', async () => {
    send.mockRejectedValueOnce(new TypeError('Network failure'));
    await expect(action()).rejects.toThrow(/result is unknown/i);
    expect(send).toHaveBeenLastCalledWith({ 'x-regency-step-up': 'signed' });
    stopped(2);
  });

  it('reports an unknown result if the initial response is lost', async () => {
    send.mockReset().mockRejectedValueOnce(new TypeError('Network failure'));
    await expect(action()).rejects.toThrow(/result is unknown/i);
    expect(request).not.toHaveBeenCalled();
    stopped();
  });

  it('stops if the server rejects the proof on the protected request', async () => {
    send.mockResolvedValueOnce(new Response(null, { status: 428 }));
    await expect(action()).rejects.toThrow(/confirmation was rejected/i);
    stopped(2);
  });

  it('uses one verified assertion once', async () => {
    expect((await action()).ok).toBe(true);
    expect(send.mock.calls).toEqual([[{}], [{ 'x-regency-step-up': 'signed' }]]);
    stopped(2);
  });

  it('uses recent sign-in only after a successful empty list', async () => {
    request.mockResolvedValueOnce(Response.json([]));
    expect((await action()).ok).toBe(true);
    expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/passkeys', '/api/step-up/sign-in']);
    expect(send.mock.calls).toEqual([[{}], [{ 'x-regency-step-up': 'sign-in' }]]);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('keeps fresh sign-in available to an account without keys and an old session', async () => {
    request.mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(new Response(null, { status: 428 }));
    await action();
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/signin?fresh=1');
    expect(send).toHaveBeenCalledOnce();
  });

  it('does not continue adding a key after the existing-key prompt is canceled', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 428 }));
    authenticate.mockRejectedValueOnce(new DOMException('Canceled', 'NotAllowedError'));
    await expect(enrolPasskey('Backup')).rejects.toThrow(canceled);
    expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/passkeys/options', '/api/step-up/options']);
    stopped(0);
  });
});
