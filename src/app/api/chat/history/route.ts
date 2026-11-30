import { NextRequest } from 'next/server';

export async function GET(request: NextRequest) {
  const backendUrl = (
    process.env.CHAT_BACKEND_URL || 'http://localhost:3000'
  ).replace(/\/+$/, '');
  const incomingUrl = new URL(request.url);
  const conversationId = incomingUrl.searchParams.get('conversationId');
  const path = conversationId
    ? `/chat/conversations/${encodeURIComponent(conversationId)}`
    : '/chat/conversations?limit=50';

  try {
    const sessionToken = request.cookies.get('ozzy_session')?.value;
    const upstream = await fetch(`${backendUrl}${path}`, {
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
      },
    });
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: {
        'Content-Type': upstream.headers.get('content-type') || 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Backend unavailable';
    return Response.json({ error: message }, { status: 502 });
  }
}
