import { NextRequest, NextResponse } from "next/server";
import { getBackendApiUrl } from "@/src/lib/server-api";

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const token = request.headers.get("authorization");

    const response = await fetch(`${getBackendApiUrl()}/marketing-website/upload-image`, {
      method: "POST",
      headers: {
        ...(token && { Authorization: token }),
      },
      body: formData,
    });

    const data = await response.json();
    return NextResponse.json(data, { status: response.status });
  } catch (error) {
    console.error("Error uploading marketing website image:", error);
    return NextResponse.json({ success: false, message: "Failed to upload image" }, { status: 500 });
  }
}
