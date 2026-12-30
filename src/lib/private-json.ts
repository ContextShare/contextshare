import { NextResponse } from 'next/server';

export function privateResponse<T extends Response>(response: T): T {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export function privateJson<T>(body: T, status = 200) {
  return privateResponse(NextResponse.json(body, { status }));
}
