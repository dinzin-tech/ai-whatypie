import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { authoption } from "../../auth/[...nextauth]/authOption";
import { getBackendApiUrl } from "@/src/lib/server-api";


export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authoption);
    const token = session?.accessToken as string;
    const contentType = request.headers.get("content-type") || "";

    let response;

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      response = await fetch(`${getBackendApiUrl()}/whatsapp/send`, {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: formData,
      });
    } else {
      const body = await request.json();
      response = await fetch(`${getBackendApiUrl()}/whatsapp/send`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
    }

    const rawBody = await response.text();
    let data: Record<string, unknown> = {};
    try {
      data = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      data = { message: rawBody || "Invalid response from backend" };
    }

    if (!response.ok) {
      const errorMsg = (data.error as string) || (data.message as string) || "send whatsapp failed";
      return NextResponse.json(
        {
          message: (data.message as string) || errorMsg,
          error: errorMsg,
          details: data.details,
        },
        { status: response.status }
      );
    }

    return NextResponse.json(data, { status: 200 });
  } catch (error: unknown) {
    console.error("send whatsapp API error:", error);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
