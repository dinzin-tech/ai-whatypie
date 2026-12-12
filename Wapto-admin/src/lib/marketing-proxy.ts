import { NextRequest, NextResponse } from "next/server";
import { getBackendApiUrl } from "@/src/lib/server-api";

export async function forwardMarketingRequest(
  request: NextRequest,
  backendPath: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET"
) {
  try {
    const token = request.headers.get("authorization");
    const search = request.nextUrl.search;
    const url = `${getBackendApiUrl()}${backendPath}${search}`;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token) {
      headers["Authorization"] = token;
    }

    const init: RequestInit = { method, headers };
    if (method === "POST" || method === "PUT") {
      const text = await request.text();
      if (text) {
        init.body = text;
      }
    }

    const response = await fetch(url, init);
    const data = await response.json();
    return NextResponse.json(data, { status: response.status });
  } catch (error) {
    console.error(`Marketing website proxy error (${method} ${backendPath}):`, error);
    return NextResponse.json(
      { success: false, message: "Failed to reach backend API" },
      { status: 500 }
    );
  }
}
