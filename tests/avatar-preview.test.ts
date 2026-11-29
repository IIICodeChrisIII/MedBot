import { describe, expect, it } from 'vitest';
import { avatarPreview } from '../src/server/avatar';

function fakeFetch(body: Record<string, unknown>, calls: string[], status = 200): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(`${String(url)} ${(init?.headers as Record<string, string>)?.Authorization ?? ''}`);
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}

describe('avatar preview photos', () => {
  it('reads imageUrl from GET /v1/avatars/{id} with the key, and caches it until the links expire', async () => {
    const calls: string[] = [];
    const exp = new Date(Date.now() + 60 * 60_000).toISOString();
    const f = fakeFetch({ imageUrl: 'https://img.example/finn.jpg', imageUrlsExpireAt: exp }, calls);
    expect(await avatarPreview('k1', 'avatar-a', f)).toBe('https://img.example/finn.jpg');
    expect(await avatarPreview('k1', 'avatar-a', f)).toBe('https://img.example/finn.jpg');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/\/v1\/avatars\/avatar-a Bearer k1$/);
  });

  it('falls back to the portrait still, and refetches once the cached links are about to expire', async () => {
    const calls: string[] = [];
    const soon = new Date(Date.now() + 60_000).toISOString(); // inside the 5-minute safety margin
    const f = fakeFetch({ imageUrl: '', portraitImageUrl: 'https://img.example/p.jpg', imageUrlsExpireAt: soon }, calls);
    expect(await avatarPreview('k1', 'avatar-b', f)).toBe('https://img.example/p.jpg');
    await avatarPreview('k1', 'avatar-b', f);
    expect(calls).toHaveLength(2);
  });

  it('throws on an Anam error (the endpoint then just leaves that patient out)', async () => {
    await expect(avatarPreview('k1', 'avatar-c', fakeFetch({}, [], 404))).rejects.toThrow(/404/);
  });
});
