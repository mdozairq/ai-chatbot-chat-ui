import { NextRequest, NextResponse } from 'next/server';

export async function GET(request: NextRequest) {
  const token = request.cookies.get('ozzy_session')?.value;
  if (!token) return NextResponse.json({ error: true, message: 'Not signed in' }, { status: 401 });

  const backendUrl = (
    process.env.CHAT_BACKEND_URL || 'http://localhost:3000'
  ).replace(/\/+$/, '');
  try {
    const upstream = await fetch(`${backendUrl}/auth/me`, {
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    const body = await upstream.text();
    const responseHeaders = {
      'Content-Type': upstream.headers.get('content-type') || 'application/json',
      'Cache-Control': 'no-store',
    };
    if (upstream.status === 401) {
      const cleared = new NextResponse(body, { status: 401, headers: responseHeaders });
      cleared.cookies.delete('ozzy_session');
      return cleared;
    }
    return new Response(body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Backend unavailable';
    return NextResponse.json({ error: true, message }, { status: 502 });
  }
}
