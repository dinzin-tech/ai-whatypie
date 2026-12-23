import { NextRequest, NextResponse } from "next/server";
import { getBackendApiUrl } from "@/src/lib/server-api";

async function proxyPublicRequest(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  try {
    const { path } = await context.params;
    const searchParams = request.nextUrl.searchParams.toString();
    const joinedPath = (path || []).join("/");
    const targetUrl = `${getBackendApiUrl()}/jathre-public/${joinedPath}${searchParams ? `?${searchParams}` : ""}`;

    const method = request.method.toUpperCase();
    const contentType = request.headers.get("content-type") || "";
    const headers: Record<string, string> = {};
    const forwardedFor = request.headers.get("x-forwarded-for");
    if (forwardedFor) {
      headers["x-forwarded-for"] = forwardedFor;
    }

    const init: RequestInit = { method, headers };

    if (!["GET", "HEAD"].includes(method)) {
      if (contentType.includes("multipart/form-data")) {
        const formData = await request.formData();
        init.body = formData;
      } else {
        headers["Content-Type"] = "application/json";
        const bodyText = await request.text();
        if (bodyText) {
          init.body = bodyText;
        }
      }
    } else {
      headers["Content-Type"] = "application/json";
    }

    const response = await fetch(targetUrl, init);
    const text = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = { success: response.ok, raw: text };
    }
    return NextResponse.json(data, { status: response.status });
  } catch (error) {
    console.error("[Jathre Public Proxy] Error:", error);
    return NextResponse.json({ success: false, message: "Public API proxy failed" }, { status: 500 });
  }
}

export async function GET(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  return proxyPublicRequest(request, context);
}

export async function POST(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  return proxyPublicRequest(request, context);
}
