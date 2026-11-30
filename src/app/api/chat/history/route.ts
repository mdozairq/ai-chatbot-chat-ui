export async function GET(request: Request) {
  const backendUrl = (
    process.env.CHAT_BACKEND_URL || 'http://localhost:3000'
  ).replace(/\/+$/, '');
  const incomingUrl = new URL(request.url);
  const conversationId = incomingUrl.searchParams.get('conversationId');
  if (!conversationId) {
    return Response.json({ error: 'conversationId is required' }, { status: 400 });
  }
  const path = `/chat/conversations/${encodeURIComponent(conversationId)}`;

  try {
    const upstream = await fetch(`${backendUrl}${path}`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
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
