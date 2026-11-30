import { NextRequest, NextResponse } from 'next/server';

const sessionCookieName = 'ozzy_session';

export async function POST(request: NextRequest) {
  const backendUrl = (
    process.env.CHAT_BACKEND_URL || 'http://localhost:3000'
  ).replace(/\/+$/, '');

  try {
    const upstream = await fetch(`${backendUrl}/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: await request.text(),
      cache: 'no-store',
    });
    const payload = await upstream.json() as {
      data?: { user?: unknown; sessionToken?: string };
      error?: boolean;
      message?: string;
      statusCode?: number;
    };
    if (!upstream.ok || !payload.data?.user || !payload.data.sessionToken) {
      return NextResponse.json(payload, {
        status: upstream.ok ? 502 : upstream.status,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    const response = NextResponse.json(
      { ...payload, data: payload.data.user },
      { status: upstream.status, headers: { 'Cache-Control': 'no-store' } },
    );
    response.cookies.set(sessionCookieName, payload.data.sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 14,
    });
    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Backend unavailable';
    return Response.json({ error: message }, { status: 502 });
  }
}
