import { NextRequest } from 'next/server';

export const maxDuration = 300;

export async function POST(request: NextRequest) {
  const backendUrl = (
    process.env.CHAT_BACKEND_URL || 'http://localhost:3000'
  ).replace(/\/+$/, '');

  let upstream: Response;
  try {
    const sessionToken = request.cookies.get('ozzy_session')?.value;
    upstream = await fetch(`${backendUrl}/chat/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
      },
      body: await request.text(),
      cache: 'no-store',
      signal: request.signal,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Backend unavailable';
    return Response.json({ error: message }, { status: 502 });
  }

  if (!upstream.ok) {
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: {
        'Content-Type': upstream.headers.get('content-type') || 'application/json',
      },
    });
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
